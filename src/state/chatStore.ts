import { plainReply } from "../lib/followUps";
import { listen } from "@tauri-apps/api/event";
import { chatModeFlags, type ChatMode } from "../lib/chatMode";
import { permissionsArg, type ChatPermissions } from "../lib/chatPermissions";
import { parseChatSubagents, subagentsArg, type ChatSubagents } from "../lib/chatSubagents";
import { parseTurnUsage } from "../lib/wsChatTurnNotes";
import { parseEngineCompaction, type EngineCompaction } from "../lib/engineCompaction";
import {
  collectEditorContext,
  parseContextSources,
  type ContextSource,
} from "../lib/editorContext";
import { create } from "zustand";
import { speakAnswer } from "../lib/speech/speakAnswer";
import {
  chatContextResets,
  getChatConversation,
  getSetting,
  setSetting,
  isRepoBusy,
  notifyStateChange,
  resetChatContext,
  repoChatPause,
  repoChatPauseArm,
  repoChatPauseClear,
  sendChatMessage,
  truncateChatFrom,
  REPO_BUSY_MARKER,
} from "../lib/tauri/commands";
import { useChatHistoryStore } from "./activityStore";
import { registerTabBusyProbe } from "./aiPanelStore";
import {
  isCancellation,
  newRunId,
  snapshotTrace,
  useAiRunStore,
  type AiRunLine,
} from "./aiRunStore";
import { translate } from "./languageStore";
import { learnedKey } from "../lib/memoryToast";
import { leavesContextAsIs, passesCompactThreshold } from "../lib/contextWindow";
import { usePreferencesStore } from "./preferencesStore";
import { pushErrorToast, pushInfoToast, pushSuccessToast } from "./toastStore";
import { confirmAction } from "./confirmStore";
import { followNotification, notify, registerNotificationAction, resolveNotification } from "./notificationStore";
import { assistantChatOnScreen, chatReplyKey, isSignInFailure, quotaResumeKey, sessionPauseKey, signInKey } from "../lib/chatTurnNotice";
import { guardModelLabel, isGuardProvider, useSessionGuardStore } from "./sessionGuardStore";
import { useWorkspaceStore } from "./workspaceStore";
import { parseTrace, traceIdOf } from "../lib/turnTrace";
import { isQueuedCancellation, whenRepoFree } from "../lib/repoQueue";
import { onAiChatDelta } from "../lib/tauri/events";
import {
  repoChatAttachBytes,
  repoChatAttachFile,
  repoChatRemoveAttachment,
  repoChatListStagedAttachments,
  chatFailedTurnChanges,
  type ChatAttachment,
  questionFiles,
  type ChatPause,
  type SkillPick,
} from "../lib/tauri/chatCommands";
import type { ActivityLogEntry, TurnUsage } from "../types/domain";
import { appendSteer } from "../lib/chatSteer";
import {
  chatQueueKey,
  dropChatQueue,
  ensureSteerListener,
  enqueueChatMessage,
  offerQueueToTurn,
  registerSteerSurface,
  retractQueued,
  settleSteers,
  holdChatQueue,
  queuedMessages,
  queuedAttachmentIds,
  releaseChatQueue,
  requeueChatMessageFirst,
  restoreChatQueue,
  shiftChatQueue,
  takeQueuedChatMessage,
  type QueuedChatMessage,
  type QueuedCommand,
} from "./chatQueueStore";
import {
  cancelQuotaResume,
  hasQuotaResume,
  registerQuotaResumeHandler,
  scheduleQuotaResumeIfLimited,
  type QuotaResumeEntry,
} from "./quotaResumeStore";

const REPO_CHAT_RESUME_SURFACE = "repoChat";

/**
 * The assistant's queue for one conversation — see `chatQueueStore`.
 *
 * Not to be confused with `lib/repoQueue`, which is the *other* wait a turn here can be in: a turn
 * that has been sent and is waiting for its repository's lease ("En cola tras …", under its
 * question). This one is the messages written while a turn of the same conversation ran, which
 * have not been sent at all yet. A queued message that is then sent can go on to wait for the
 * repository too; the two never describe the same message at the same moment.
 */
const queueOf = (conversationId: string) => chatQueueKey("panel", conversationId);

/** Conversations whose running turn was stopped to be asked again — see `retryTurn`. */
const retryAfterStop = new Set<string>();

/** Conversations whose running turn was paused rather than stopped — see `pause`. */
const pausing = new Set<string>();
/** Of those, the ones the session guard paused (`ai-session-guard-paused`) rather than a click. */
const guardPaused = new Set<string>();
/** «Enviar ahora»: the queued message to send the moment a pause lands, by conversation. */
const sendNowAfterPause = new Map<string, { projectId: string; itemId: string }>();

/** Puts images back on a conversation's composer — a question that never ran, or a queued one
 *  taken back into the box — without doubling one that is already there. */
function restageFiles(conversationId: string, files: ChatAttachment[]) {
  useChatStore.setState((s) => {
    const current = s.attachments[conversationId] ?? [];
    const known = new Set(current.map((file) => file.id));
    return { attachments: { ...s.attachments, [conversationId]: [...files.filter((file) => !known.has(file.id)), ...current] } };
  });
}

/**
 * Puts back the files a conversation had staged in the composer when the app last ran: the copies
 * are on disk (`repo_chat_attach_*`), only the chips lived in memory. Merged by id and never over
 * anything already staged this session.
 *
 */
async function restoreStagedAttachments(conversationId: string): Promise<void> {
  const listed = await repoChatListStagedAttachments(conversationId).catch(
    () => null,
  );
  // The restored queue claims its own files first, so they are not also offered on the composer.
  await restoreChatQueue(queueOf(conversationId), listed);
  const carried = queuedAttachmentIds(queueOf(conversationId));
  // The backend counts a file as staged when no *saved* question names it — which includes the
  // question running right now and a stopped turn that was never written. Those files went out
  // with their question; putting them back on the composer sent them again with the next one.
  for (const message of useChatStore.getState().byConversation[conversationId]?.messages ?? [])
    for (const file of message.attachments ?? []) carried.add(file.id);
  const files = (listed ?? []).filter((file) => !carried.has(file.id));
  if (files.length > 0) restageFiles(conversationId, files);
}

/** The repository name the backend puts after its busy marker. */
function repoNameFromBusy(error: string): string {
  const at = error.indexOf(REPO_BUSY_MARKER);
  return at < 0 ? "" : error.slice(at + REPO_BUSY_MARKER.length).replace(/"$/, "").trim();
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** Response time in milliseconds — only set for assistant messages */
  responseTimeMs?: number;
  /** When this turn happened, RFC 3339. Comes from the persisted row for anything the backend
   * recorded, so reopening a conversation shows the original instant rather than "now". */
  createdAt?: string;
  /** Which engine produced this answer — pinned per message rather than read from the current
   * setting, so a conversation that switched models mid-way still says what each turn ran on.
   * Assistant messages only; `undefined` for turns recorded before this was tracked. */
  provider?: string;
  model?: string;
  engineVersion?: string;
  /** What the engine printed while producing this answer — kept with the message so the trace
   * outlives the run. A reopened turn carries `traceId` instead, until its disclosure is opened. */
  trace?: AiRunLine[];
  /** The stored row whose trace this turn has but was read without: fetched on demand through
   * `lib/turnTrace.ts` when the disclosure is opened, rather than with the transcript. */
  traceId?: string;
  /** This turn failed; `content` is the raw engine error (still carrying the quota marker, so the
   * bubble can re-derive the billing link when a past conversation is reopened). */
  isError?: boolean;
  /** The user stopped this turn. Not an error — it gets its own muted note in the transcript
   * rather than a red failure banner. */
  isCancelled?: boolean;
  /** On a question: the engine took it with nothing above it in context, because it ran as another
   * account than the turn before (see `turnsToMessages`). Who answered from here on, for the line
   * the transcript draws above it. */
  accountBreak?: { provider: string; accountId: string | null };
  /** On an answer: the account it ran as (`null` the system one), for its stamp; absent when unknown. */
  accountId?: string | null;
  /** On a question: the first one after `/clear`, which started a fresh engine session. The `/clear`
   * is kept on disk (`reset_chat_context`), so a reopened conversation draws the line here too. */
  contextReset?: boolean;
  /** On a question: the skill it was sent with, picked in the composer. Live only, like the above. */
  skill?: string;
  /** On a question: the images sent with it. Live only too — a reopened question names them in its
   *  own text, and the bubble reads them back out of that (`lib/attachmentNote`). */
  attachments?: ChatAttachment[];
  /** On a question asked in plan mode, and on its answer: the turn ran read-only and answered with a
   *  plan, which the panel offers to carry out. Live only. */
  plan?: boolean;
  /** With `plan`: the turn was asked in guide mode and answered with a step-by-step for the person
   *  (`lib/chatMode`). Live only. */
  guide?: boolean;
  /** On an answer: the files the turn changed and the checkpoint taken before it — the per-turn
   *  review under the bubble. Read back from the row, so a reopened conversation keeps it. */
  changes?: TurnChanges;
  /** The `activity_log` row this message is stored as, once known — what ties a live bubble to the
   *  row a reload (or `reconcile`) reads back, so the two are never both drawn. Assistant messages. */
  rowId?: string;
  /** On an answer: what the turn spent, as the engine reported it. Absent when it reported nothing —
   *  which is not the same as free. Live only. */
  usage?: TurnUsage;
  /** On an answer: the engine compacted its own session in this turn (`lib/engineCompaction`). */
  engineCompaction?: EngineCompaction;
  /** On an answer: what CodeFlow put in front of the engine — «Contexto usado». Read back from the
   *  row too. */
  context?: ContextSource[];
}

/** What a chat turn changed on disk: the checkpoint from before it, and the files that differed
 *  from it when it ended. */
export interface TurnChanges {
  /** Empty, with no `paths`, when the turn changed only other repositories (`also`). */
  checkpointId: string;
  paths: string[];
  /** The other repositories the chat was given that the turn changed, each with its own
   *  restore point — see the «repos» chip. */
  also?: OtherRepoChanges[];
}

export interface OtherRepoChanges {
  repo: string;
  path: string;
  checkpointId: string;
  paths: string[];
}

const stringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The other repositories a turn of `projectId`'s chat is given: the ones picked that are still in
 *  its workspace — a repository removed or moved since is dropped, never sent — and never its own. */
export function reposArg(projectId: string, picked: readonly string[] | undefined): string[] | null {
  if (!picked || picked.length === 0) return null;
  const ws = useWorkspaceStore.getState();
  const workspaceId = ws.workspaceOfProject(projectId);
  const siblings = new Set((workspaceId ? ws.projectsByWorkspace[workspaceId] ?? [] : []).map((p) => p.id));
  const kept = picked.filter((id) => id !== projectId && siblings.has(id));
  return kept.length > 0 ? kept : null;
}

/** `ChatReply.checkpoint` / `ActivityLogEntry.checkpoint` — `{"id", "paths", "also"?}` as the
 *  backend stores it — or `undefined` for a turn that changed nothing or is too old to say. */
export function parseTurnChanges(json: string | null | undefined): TurnChanges | undefined {
  if (!json) return undefined;
  try {
    const value = JSON.parse(json) as { id?: unknown; paths?: unknown; also?: unknown };
    if (typeof value.id !== "string" || !Array.isArray(value.paths)) return undefined;
    const paths = stringsOf(value.paths);
    const also: OtherRepoChanges[] = (Array.isArray(value.also) ? value.also : []).flatMap((part: unknown) => {
      if (!part || typeof part !== "object") return [];
      const p = part as Record<string, unknown>;
      const changed = stringsOf(p.paths);
      if (typeof p.path !== "string" || typeof p.id !== "string" || !p.id || changed.length === 0) return [];
      return [{ repo: typeof p.repo === "string" ? p.repo : "", path: p.path, checkpointId: p.id, paths: changed }];
    });
    if (paths.length === 0 && also.length === 0) return undefined;
    return also.length > 0 ? { checkpointId: value.id, paths, also } : { checkpointId: value.id, paths };
  } catch {
    return undefined;
  }
}

/** One conversation, live in memory for as long as the app runs.
 *
 * This store is keyed by *conversation*, not by project, and that is the whole point: a turn is
 * in flight for however long the engine takes, and in the meantime the user is free to start a
 * new chat, reopen an old one or go read a PR review. The reply has to land in the conversation
 * that asked the question — when the state was one slot per project, "new chat" and "reopen"
 * both overwrote that slot, so the answer either vanished or, worse, was appended to whatever
 * conversation happened to be on screen when it arrived.
 *
 * Nothing here is ever dropped on a view change: sessions are only removed when their
 * conversation is deleted from history (see `discard`). */
export interface ChatSession {
  /** Which project this conversation belongs to. Kept on the session because the store is no
   * longer keyed by project — a reply landing while a different chat is on screen still has to
   * know where it is filed, and Activity needs it to list a project's live conversations. */
  projectId: string;
  /** *Our* id for this conversation, minted on its first message and kept until it is deleted.
   * This is what every turn is filed under, so a conversation is one activity no matter how the
   * engine behaves — engines are inconsistent here (Codex reports one fixed sentinel for every
   * run; the Claude CLI can mint a new id per resumed turn), which is exactly why the app can't
   * borrow their ids for this. It is also this store's key. */
  conversationId: string;
  messages: ChatMessage[];
  /** The engine's session id to `--resume` — `null` means the next message starts a fresh
   * engine session (there isn't one yet, or it was explicitly cleared). */
  sessionId: string | null;
  /** Model that answered the most recent turn, as reported by the CLI. Beats the configured
   * setting for the panel's model chip, since a blank setting lets the CLI choose and only
   * the reply says what it chose. `null` until the first answer of a conversation. */
  model: string | null;
  sending: boolean;
  /** Id of the turn currently in flight — what the panel streams output for and what the stop
   * button cancels. `null` when nothing is running. */
  runId: string | null;
  /** When the in-flight turn started. The run log's timer is anchored to this rather than to when
   * the log was mounted, so coming back to a conversation after five minutes away shows five
   * minutes — not a stopwatch that restarts every time you look at it. */
  runStartedAt: number | null;
  /** The first question asked, so a conversation that hasn't finished a turn yet still has
   * something to call itself in the Activity list. Once the backend has recorded it, the
   * persisted row's title wins. */
  title: string;
  createdAt: number;
  /** Last time anything happened here, so Activity can sort live rows against persisted ones. */
  updatedAt: number;
  /** True once a turn landed and the backend wrote its row. Only a persisted conversation can be
   * reconciled against the history list — one whose first turn errored or was stopped has no row
   * on disk by design, and must not be mistaken for one the user deleted. */
  persisted: boolean;
  /** The reply as it is being written, for an engine that streams (Claude). Plain text, rendered
   *  in place of the bubble's content until the turn lands whole. `""` when nothing streams. */
  streamText: string;
  /** A question taken back before it ever ran — stopped while it was queued behind another run.
   *  The composer puts it back where it was typed and clears this. */
  restored: string | null;
  /** `/clear` was run and nothing has been asked since: the next question starts a fresh engine
   *  session and draws the line above it. Read back from disk, so it survives a restart and is the
   *  same in every window. */
  resetPending: boolean;
  /** What the engine reported holding in context on the last turn — the composer's meter. `null`
   *  until an engine that reports it (Claude) answers here, and after a `/clear`. */
  contextTokens: number | null;
}

/** A skill picked for one turn — `chat_send`'s `SkillPick` itself rather than a copy of its shape:
 *  both composers pick from the same `/` menu, and a queued message (`chatQueueStore`) carries its
 *  skill in that one type whichever chat it was written in. */
export type ChatSkillPick = SkillPick;

/** Which engine a conversation runs on, when it has been pinned rather than left to the routing. */
export interface ChatEngine {
  provider: string;
  model: string;
  account?: string | null;
}

function newSession(projectId: string, conversationId: string): ChatSession {
  const now = Date.now();
  return {
    projectId,
    conversationId,
    messages: [],
    sessionId: null,
    model: null,
    sending: false,
    runId: null,
    runStartedAt: null,
    title: "",
    createdAt: now,
    updatedAt: now,
    persisted: false,
    streamText: "",
    restored: null,
    resetPending: false,
    contextTokens: null,
  };
}

/** How much of the first question stands in for the conversation's name until the backend has
 * recorded one. Long enough to tell two chats apart, short enough for the Activity row. */
const LIVE_TITLE_MAX = 60;

function liveTitle(message: string): string {
  const oneLine = message.replace(/\s+/g, " ").trim();
  return oneLine.length > LIVE_TITLE_MAX ? `${oneLine.slice(0, LIVE_TITLE_MAX)}…` : oneLine;
}

/** The prefix the backend files a stopped turn's row under — a stopped turn that changed files is
 *  kept (as an error row) so its changes stay reviewable; the text itself is not an answer. */
const CANCELLED_ROW = "RUN_CANCELLED::";
const isCancelledRow = (e: ActivityLogEntry): boolean =>
  e.is_error && e.answer.startsWith(CANCELLED_ROW);

/** Rehydrates a stored trace — see `lib/turnTrace.ts`, where it lives now that every transcript
 * fetches traces one turn at a time. Re-exported for the callers that always imported it from here. */
export { parseTrace };

/**
 * The live half of `turnsToMessages`: the reply said it ran as another account than the turn before
 * (`account_changed`, the backend's own verdict), so the question it answered — the last one asked —
 * gets the line. A mark in the transcript rather than a toast: a toast is gone in seconds, and this
 * is a fact about the conversation for as long as it is read.
 */
function markAccountBreak(messages: ChatMessage[], answeredBy: ChatMessage["accountBreak"] | null): ChatMessage[] {
  if (!answeredBy) return messages;
  const question = messages.map((m) => m.role).lastIndexOf("user");
  if (question < 0) return messages;
  return messages.map((m, i) => (i === question ? { ...m, accountBreak: answeredBy } : m));
}

/**
 * A conversation's stored turns as the transcript shows them: a question and its answer each.
 *
 * Also where the engine changed sessions. This chat resumes the engine's own session rather than
 * replaying the transcript into it, and a session lives in the account that made it — so a turn that
 * ran as another account than the one before it started a fresh session, which the backend hands the
 * conversation so far (or its summary). Its question carries `accountBreak`, and the transcript draws
 * the line there. Worked out from the rows
 * rather than kept from the live reply, so a reopened conversation still shows where it happened.
 *
 * Mirrors `session_for_engine` in `claude_cmd.rs`: a turn is compared with the last one that recorded
 * an engine (failed ones included, as the backend compares them), only once there was a session to
 * lose, and only on the same provider — a provider change resets too, but the panel's picker does not
 * allow one mid-conversation. A failed turn draws no line: the live reply that would have drawn it
 * never arrived either, and the transcript has to read the same reopened as it did live.
 */
/** `activity_log.question_files`: what a question carried. A malformed value carries nothing. */
function parseQuestionFiles(json: string | null | undefined): { attachments?: ChatAttachment[]; skill?: string } {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as { files?: { id: string; name: string; path: string; isImage: boolean }[]; skill?: string | null };
    return { attachments: questionFiles(Array.isArray(parsed.files) ? parsed.files : []), skill: parsed.skill || undefined };
  } catch {
    return {};
  }
}

export function turnsToMessages(entries: ActivityLogEntry[], cleared: readonly number[] = []): ChatMessage[] {
  let session: string | null = null;
  let last: { provider: string; account: string | null } | null = null;
  return entries.flatMap((e, index) => {
    const account = e.account_id ?? null;
    const broke =
      !e.is_error && session !== null && last !== null && e.provider !== null && last.provider === e.provider && last.account !== account;
    if (e.provider) last = { provider: e.provider, account };
    session = e.engine_session_id ?? session;
    const stopped = isCancelledRow(e);
    const carried = parseQuestionFiles(e.question_files);
    const question: ChatMessage = {
      role: "user",
      content: e.question,
      createdAt: e.created_at,
      // The chips it was asked with, as they were drawn live — and what «Regenerar» resends.
      ...(carried.attachments ? { attachments: carried.attachments } : {}),
      ...(carried.skill ? { skill: carried.skill } : {}),
    };
    if (broke && e.provider)
      question.accountBreak = { provider: e.provider, accountId: account };
    // Where a `/clear` started the engine over — kept on disk, so a reopened transcript draws it too.
    if (cleared.includes(index)) question.contextReset = true;
    return [
      question,
      {
        role: "assistant" as const,
        content: stopped ? "" : e.answer,
        rowId: e.id,
        responseTimeMs: e.response_time_ms ?? undefined,
        createdAt: e.created_at,
        provider: e.provider ?? undefined,
        model: e.model ?? undefined,
        engineVersion: e.engine_version ?? undefined,
        accountId: e.account_id ?? null,
        isError: stopped ? undefined : e.is_error,
        isCancelled: stopped ? true : undefined,
        trace: parseTrace(e.trace),
        traceId: traceIdOf(e.trace, e.id),
        changes: parseTurnChanges(e.checkpoint),
        usage: parseTurnUsage(e.usage),
        engineCompaction: parseEngineCompaction(e.engine_compaction),
        context: (() => {
          const sources = parseContextSources(e.context);
          return sources.length > 0 ? sources : undefined;
        })(),
      },
    ];
  });
}

/** «Editar y reenviar»: the question being rewritten. `index` is its position in `messages` (a
 *  question is always followed by its answer, stopped or failed ones included), `fromTurn` its
 *  1-based turn number for the line above the box. */
export interface EditingTurn {
  index: number;
  fromTurn: number;
}

/**
 * What replacing the thread from the question at `index` removes, worked out from the transcript.
 *
 * - `kept`: everything before it.
 * - `laterTurns`: the questions asked after it, whose answers go too — what the confirmation counts.
 * - `cutRowId`: the stored row to cut from. The first `rowId` at or after the question: a stopped
 *   turn is never written to disk, so its own bubble has none and the cut falls on the next stored
 *   turn, which is the first row that must go. `null` when nothing from here on is stored.
 */
export function editPlan(
  messages: readonly ChatMessage[],
  index: number,
): { kept: ChatMessage[]; laterTurns: number; cutRowId: string | null } {
  const rest = messages.slice(index);
  return {
    kept: messages.slice(0, index),
    laterTurns: rest.slice(1).filter((m) => m.role === "user").length,
    cutRowId: rest.find((m) => m.rowId)?.rowId ?? null,
  };
}

/** Stand-in for "this project has no conversation open" — a fresh, empty session the chat panel
 * can render without special-casing. Never stored. */
const EMPTY_CHAT: ChatSession = newSession("", "");

const EMPTY_LIVE: ChatSession[] = [];

/**
 * How many reopened transcripts stay in memory.
 *
 * Nothing used to leave `byConversation` except a delete, so a session spent reading twenty past
 * conversations ended up holding all twenty — messages *and* the process trace of every turn in
 * them. Five is what the panel can plausibly be moved between without paying for a reload.
 *
 * A collapsed conversation is not lost: `ensureLoaded` reads it back from `activity_log` exactly as it
 * does one that was never opened this session. That reload is only trustworthy for a conversation
 * the backend actually wrote a row for, which is what `evictable` below is checking.
 */
const MAX_LIVE_CONVERSATIONS = 5;

/** Conversation ids in the order they were last opened, oldest first. Bookkeeping rather than
 * state: nothing renders it, so keeping it in the store would re-render every subscriber on each
 * switch for nothing. */
let recentConversations: string[] = [];

/** Conversations an assistant tab is showing — never collapsed, the panel would go blank under
 *  the user. Kept current by the panel (see `setPinned`). */
let pinnedConversations = new Set<string>();

/** Conversations with an edit being confirmed or cut right now: a second Enter must not open a second dialog. */
const editsInFlight = new Set<string>();
async function guardedEdit(
  conversationId: string,
  run: () => Promise<boolean>,
): Promise<boolean> {
  if (editsInFlight.has(conversationId)) return false;
  editsInFlight.add(conversationId);
  try {
    return await run();
  } finally {
    editsInFlight.delete(conversationId);
  }
}

/** Bumped when a conversation is cut short by an edit: a `reconcile` that began before the cut holds
 *  rows that no longer exist and must not apply them. */
const truncationEpoch = new Map<string, number>();

/** Which conversation each in-flight turn belongs to, so a streamed fragment finds its bubble. */
/** Conversations whose history `ensureLoaded` is reading for the first time, until it lands. */
const historyLoads = new Map<string, Promise<void>>();
const runToConversation = new Map<string, string>();

/** Adds what the model read mid-turn (`steer.rs`) to the question of the turn it is answering —
 *  the last one asked, since only a running turn reads anything. */
function addSteersToQuestion(conversationId: string, texts: readonly string[]): void {
  if (texts.length === 0) return;
  useChatStore.setState((s) => {
    const session = s.byConversation[conversationId];
    if (!session) return s;
    const at = session.messages.map((m) => m.role).lastIndexOf("user");
    if (at === -1) return s;
    const messages = session.messages.slice();
    messages[at] = { ...messages[at], content: texts.reduce(appendSteer, messages[at].content) };
    return { byConversation: { ...s.byConversation, [conversationId]: { ...session, messages } } };
  });
}

registerSteerSurface({
  keyOfRun: (runId) => {
    const conversationId = runToConversation.get(runId);
    return conversationId ? queueOf(conversationId) : null;
  },
  onAbsorbed: (runId, text) => {
    const conversationId = runToConversation.get(runId);
    if (conversationId && useChatStore.getState().byConversation[conversationId]?.runId === runId) addSteersToQuestion(conversationId, [text]);
  },
  filesOfRun: (runId) => {
    const conversationId = runToConversation.get(runId);
    return conversationId ? { filesIn: "repo", conversationId } : undefined;
  },
});
let deltaListener: Promise<unknown> | null = null;

/**
 * Subscribes once to `ai:chat-delta`, the channel a streaming engine writes a reply to as it goes.
 *
 * Only the answer's text is kept: the reasoning stream has nowhere to go in a panel this narrow,
 * and the finished turn still carries the full trace. Each fragment replaces the session object —
 * the bubble is memoised on its props, and a mutated string would look frozen on screen.
 */
function ensureDeltaListener(): void {
  if (deltaListener) return;
  deltaListener = onAiChatDelta((event) => {
    if (event.kind !== "text") return;
    const conversationId = runToConversation.get(event.runId);
    if (!conversationId) return;
    useChatStore.setState((s) => {
      const session = s.byConversation[conversationId];
      if (!session || session.runId !== event.runId) return s;
      return {
        byConversation: {
          ...s.byConversation,
          [conversationId]: { ...session, streamText: session.streamText + event.text },
        },
      };
    });
  }).catch(() => {
    // No event bridge (a test DOM): nothing streams, and the reply still lands whole.
    deltaListener = null;
  });
}

/**
 * The model the last reply of a collapsed conversation ran on.
 *
 * Reopening reads the transcript back from disk, and the archived rows carry no model — so without
 * this the composer's chip would silently fall back to the configured setting for a chat the user
 * was talking to a minute ago. Two dozen bytes per conversation to keep the chip saying the same
 * thing before and after an eviction the user never asked for and cannot see.
 */
const modelOfCollapsed = new Map<string, string>();

function touchConversation(conversationId: string): void {
  recentConversations = recentConversations.filter((id) => id !== conversationId);
  recentConversations.push(conversationId);
}

/**
 * Collapses the least recently opened transcripts back to what is on disk.
 *
 * What is deliberately **never** collapsed, because none of it could be read back:
 * - a turn still in flight (its reply has nowhere to land, and the panel is showing it);
 * - whatever a project is currently pointing at (the panel would go blank under the user);
 * - an unpersisted conversation — one whose only turn was stopped or is still running has no row
 *   on disk at all, and would disappear from Activity as well as from the panel;
 * - one holding a stopped turn: the backend never writes those, so the muted "stopped" note and
 *   the question above it exist only here.
 */
function pruneConversations(): void {
  const { byConversation } = useChatStore.getState();
  const ids = Object.keys(byConversation);
  if (ids.length <= MAX_LIVE_CONVERSATIONS) return;
  const active = pinnedConversations;
  // Anything never touched counts as freshest, so an unknown id is simply not a candidate. Ids of
  // conversations that have since gone would otherwise sit in the list for ever.
  recentConversations = recentConversations.filter((id) => byConversation[id] !== undefined);
  const candidates = recentConversations;

  // A conversation with messages queued keeps its session too: they exist only in memory, and
  // sending one needs the session — its project, its engine session — that a collapse would drop.
  const evictable = (session: ChatSession): boolean =>
    !session.sending &&
    session.persisted &&
    !active.has(session.conversationId) &&
    !session.messages.some((m) => m.isCancelled) &&
    queuedMessages(queueOf(session.conversationId)).length === 0;

  const gone = new Set<string>();
  for (const id of candidates) {
    if (ids.length - gone.size <= MAX_LIVE_CONVERSATIONS) break;
    const session = byConversation[id];
    if (evictable(session)) {
      if (session.model) modelOfCollapsed.set(id, session.model);
      gone.add(id);
    }
  }
  if (gone.size === 0) return;
  recentConversations = recentConversations.filter((id) => !gone.has(id));
  useChatStore.setState((s) => {
    const rest: Record<string, ChatSession> = {};
    for (const id of Object.keys(s.byConversation)) {
      if (!gone.has(id)) rest[id] = s.byConversation[id];
    }
    return { byConversation: rest };
  });
}

/**
 * What a conversation's composer picked — engine (with its account), thinking level, plan mode —
 * kept in `app_settings` so it survives a restart. Held only in memory these used to fall back to
 * the routing's defaults on reopening: the account changed under the conversation, and since an
 * engine session belongs to one account (`session_for_engine`), the next turn silently started a
 * fresh one with none of the context. Same persistence shape as the panel's drafts: one blob,
 * written after its read, capped, debounced.
 */
const PREFS_KEY = "ai_panel_conversation_prefs";
const MAX_PREFS = 200;
const PREFS_DEBOUNCE_MS = 400;
interface ConversationPrefs {
  engine?: ChatEngine;
  effort?: string;
  plan?: boolean;
  /** Guide mode, with `plan` — see `lib/chatMode`. */
  guide?: boolean;
  /** Only «Completo» is stored: «Restringido» is the default and needs no entry. */
  permissions?: ChatPermissions;
  /** «Subagentes», when the conversation chose anything — see `lib/chatSubagents`. */
  subagents?: ChatSubagents;
  /** Other repositories added in the «repos» chip (project ids). */
  repos?: string[];
}
let prefsLoad: Promise<void> | null = null;
let prefsTimer: ReturnType<typeof setTimeout> | null = null;

function parsePrefs(raw: string | null): Record<string, ConversationPrefs> {
  const out: Record<string, ConversationPrefs> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") return out;
    for (const [id, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!value || typeof value !== "object") continue;
      const v = value as Record<string, unknown>;
      const prefs: ConversationPrefs = {};
      const engine = v.engine as Record<string, unknown> | undefined;
      if (
        engine &&
        typeof engine.provider === "string" &&
        typeof engine.model === "string"
      ) {
        prefs.engine = {
          provider: engine.provider,
          model: engine.model,
          account: typeof engine.account === "string" ? engine.account : null,
        };
      }
      if (typeof v.effort === "string" && v.effort) prefs.effort = v.effort;
      if (v.plan === true) prefs.plan = true;
      if (v.plan === true && v.guide === true) prefs.guide = true;
      if (v.permissions === "full") prefs.permissions = "full";
      const subagents = parseChatSubagents(v.subagents);
      if (subagents) prefs.subagents = subagents;
      const repos = stringsOf(v.repos);
      if (repos.length > 0) prefs.repos = repos;
      out[id] = prefs;
    }
  } catch {
    // A corrupt blob is a lost preference, never a broken chat.
  }
  return out;
}

/** Merges the stored picks into the store, once. What was picked this session is newer and wins. */
export function loadConversationPrefs(): Promise<void> {
  if (!prefsLoad) {
    prefsLoad = (async () => {
      const stored = parsePrefs(await getSetting(PREFS_KEY).catch(() => null));
      useChatStore.setState((s) => {
        const engineByConversation = { ...s.engineByConversation };
        const effortByConversation = { ...s.effortByConversation };
        const planByConversation = { ...s.planByConversation };
        const guideByConversation = { ...s.guideByConversation };
        const permissionsByConversation = { ...s.permissionsByConversation };
        const subagentsByConversation = { ...s.subagentsByConversation };
        const reposByConversation = { ...s.reposByConversation };
        for (const [id, prefs] of Object.entries(stored)) {
          if (prefs.repos && !(id in reposByConversation))
            reposByConversation[id] = prefs.repos;
          if (prefs.engine && !(id in engineByConversation))
            engineByConversation[id] = prefs.engine;
          if (prefs.effort && !(id in effortByConversation))
            effortByConversation[id] = prefs.effort;
          if (prefs.plan && !(id in planByConversation)) {
            planByConversation[id] = true;
            if (prefs.guide && !(id in guideByConversation)) guideByConversation[id] = true;
          }
          if (prefs.permissions && !(id in permissionsByConversation))
            permissionsByConversation[id] = prefs.permissions;
          if (prefs.subagents && !(id in subagentsByConversation))
            subagentsByConversation[id] = prefs.subagents;
        }
        return {
          engineByConversation,
          effortByConversation,
          planByConversation,
          guideByConversation,
          permissionsByConversation,
          subagentsByConversation,
          reposByConversation,
        };
      });
    })();
  }
  return prefsLoad;
}

function persistPrefs(): void {
  if (prefsTimer) clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    prefsTimer = null;
    void writePrefs();
  }, PREFS_DEBOUNCE_MS);
}

/** Writes a pick still waiting out the debounce now — before another window reads them (a chat
 *  island booting on a conversation picked a moment ago). Nothing pending, nothing written. */
export async function flushConversationPrefs(): Promise<void> {
  if (!prefsTimer) return;
  clearTimeout(prefsTimer);
  prefsTimer = null;
  await writePrefs();
}

async function writePrefs(): Promise<void> {
  await loadConversationPrefs();
  const s = useChatStore.getState();
  const ids = new Set([
    ...Object.keys(s.engineByConversation),
    ...Object.keys(s.effortByConversation),
    ...Object.keys(s.planByConversation),
    ...Object.keys(s.permissionsByConversation),
    ...Object.keys(s.subagentsByConversation),
    ...Object.keys(s.reposByConversation),
  ]);
  const entries: [string, ConversationPrefs][] = [];
  for (const id of ids) {
    const prefs: ConversationPrefs = {};
    if (s.engineByConversation[id])
      prefs.engine = s.engineByConversation[id];
    if (s.effortByConversation[id])
      prefs.effort = s.effortByConversation[id];
    if (s.planByConversation[id]) prefs.plan = true;
    if (s.planByConversation[id] && s.guideByConversation[id]) prefs.guide = true;
    if (s.permissionsByConversation[id] === "full") prefs.permissions = "full";
    const subagents = subagentsArg(s.subagentsByConversation[id]);
    if (subagents) prefs.subagents = subagents;
    if (s.reposByConversation[id]?.length) prefs.repos = s.reposByConversation[id];
    if (Object.keys(prefs).length > 0) entries.push([id, prefs]);
  }
  await setSetting(
    PREFS_KEY,
    JSON.stringify(Object.fromEntries(entries.slice(-MAX_PREFS))),
  ).catch(() => {});
}

interface ChatState {
  byConversation: Record<string, ChatSession>;
  /** «Pausar» marks by conversation, as the backend keeps them (`chat_pause.rs`); absent or `null`
   *  for one that is not paused. Read on load and after a pause. */
  pauses: Record<string, ChatPause | null>;
  /** Re-reads one conversation's mark. */
  loadPause: (conversationId: string) => Promise<void>;
  /** «Pausar»: stops the running turn, keeping its session and what it left half done. */
  pause: (conversationId: string) => void;
  /**
   * «Enviar ahora» on a queued message: pauses the running turn and, once it has stopped, sends that
   * message as the turn that carries on — the queue behind it follows. With nothing running it is
   * just sent. A turn waiting on its sub-agents reads nothing until they finish, so this is how a
   * message gets in front of it.
   */
  sendQueuedNow: (projectId: string, conversationId: string, itemId: string) => void;
  /** «Continuar»: the turn that carries on, told it was paused. The queue a pause held goes after it. */
  continuePaused: (projectId: string, conversationId: string) => Promise<void>;
  /** When a paused conversation carries on by itself (ms since the epoch), or `0` for never. */
  armPause: (conversationId: string, resumeAt: number) => Promise<void>;
  /** Leaves a paused conversation as a stopped one. */
  dismissPause: (conversationId: string) => Promise<void>;
  /**
   * Engines pinned per conversation from the composer's chip.
   *
   * The chip used to write the *chat task's routing* — a settings change disguised as a choice about
   * this chat, which also re-pointed every other conversation and the chat workspace's next one.
   * A pick now belongs to the conversation it was made in, and rides each of its turns as the
   * per-turn override `send_chat_message` already accepts.
   */
  engineByConversation: Record<string, ChatEngine>;
  /** The thinking level picked in each conversation's composer — `""` (absent) leaves the CLI on
   *  its own default, as in the chat workspace. Rides every turn of that conversation. */
  effortByConversation: Record<string, string>;
  setEffort: (conversationId: string, effort: string) => void;
  /** Plan mode, per conversation: while on, each turn runs read-only and answers with a plan. */
  planByConversation: Record<string, boolean>;
  setPlan: (conversationId: string, on: boolean) => void;
  /** Guide mode, per conversation, read only while `planByConversation` is on — see `lib/chatMode`. */
  guideByConversation: Record<string, boolean>;
  /** The mode chip: Editar, Plan or Guía, setting both flags at once. */
  setMode: (conversationId: string, mode: ChatMode) => void;
  /** The permissions selector beside «Plan», per conversation — absent is «Restringido». See
   *  `lib/chatPermissions`. Rides every turn of that conversation that is not a plan turn. */
  permissionsByConversation: Record<string, ChatPermissions>;
  setPermissions: (conversationId: string, permissions: ChatPermissions) => void;
  /** «Subagentes», per conversation — absent is «Como en Ajustes». See `lib/chatSubagents`. Rides
   *  every turn of that conversation. */
  subagentsByConversation: Record<string, ChatSubagents>;
  setSubagents: (conversationId: string, subagents: ChatSubagents) => void;
  /** The other repositories of the workspace each conversation was given in its «repos» chip
   *  (project ids) — absent is only its own. Rides every turn; a repository removed since is
   *  dropped when sending (`reposArg`). */
  reposByConversation: Record<string, string[]>;
  setRepos: (conversationId: string, repos: string[] | null) => void;
  /**
   * Asks `message` in `conversationId` — the conversation the assistant tab names, created on its
   * first question.
   *
   * Fire-and-forget — the reply lands in its own conversation whenever it arrives, so it isn't
   * lost (or misfiled) if the user switches tabs or closes the panel while the engine answers. A
   * second turn *within the same conversation* is refused (an engine session resumes once at a
   * time). A turn that finds the repository busy — another conversation, an analysis, a fix all
   * hold the same lease — waits for it instead of failing: see `lib/repoQueue`.
   */
  send: (
    projectId: string,
    conversationId: string,
    message: string,
    skill?: ChatSkillPick | null,
    /** This question's own files — a queued message's. Absent: whatever the composer has staged. */
    files?: ChatAttachment[],
  ) => void;
  /**
   * Files staged in each conversation's composer — any file, not only images — already copied under
   * the app's own root (`repoChatAttach*`), so a chip is a file that exists and removing it deletes
   * the copy. They go with the next question and leave the box when it is sent or queued.
   */
  attachments: Record<string, ChatAttachment[]>;
  /** The file staged, or `null` when it could not be (the toast says why). */
  attachFilePath: (conversationId: string, sourcePath: string) => Promise<ChatAttachment | null>;
  attachFileBytes: (conversationId: string, name: string, data: Uint8Array) => Promise<ChatAttachment | null>;
  removeAttachment: (conversationId: string, attachmentId: string) => void;
  /** Takes a queued message out for good — and the copies of its images with it. */
  discardQueued: (conversationId: string, itemId: string) => void;
  /** «Descartar todo»: the whole queue, and the copies of the files its messages carried. */
  discardAllQueued: (conversationId: string) => void;
  /**
   * Stops the running turn and asks the same question again — skill and images included — once the
   * stop has landed: what the run card offers when a turn has gone quiet and the user would rather
   * start it over than wait. The stopped turn stays in the transcript, as any stop does.
   */
  retryTurn: (conversationId: string) => void;
  /** Takes a queued message back into the box: its images go back on the composer. */
  editQueued: (conversationId: string, itemId: string) => QueuedChatMessage | null;
  /**
   * What the composer's Enter does: sends now when this conversation is free, queues otherwise —
   * the same rule as the chat workspace's (`conversationStore.submit`), over this store's turns.
   *
   * Busy is a turn in flight, including one still waiting for its repository, or a queue that
   * still has something in it: a message written after three others is the fourth. `command` is
   * `/clear`, the one panel command that has to wait its turn — the questions queued before it keep
   * the engine session they were asked in, the ones after it start a fresh one.
   */
  submit: (
    projectId: string,
    conversationId: string,
    message: string,
    /** `files`: the files this message carries, instead of the composer's staged ones — `[]` for
     *  none. Every send that is not the composer's own (Regenerate, an answer card, «Ejecutar el
     *  plan», `/compact`) passes it, so it never takes what was staged for the next question. */
    opts?: { skill?: ChatSkillPick | null; command?: QueuedCommand; files?: ChatAttachment[] },
  ) => void;
  /** The question each conversation's box is rewriting, if any — see {@link EditingTurn}. */
  editing: Record<string, EditingTurn | undefined>;
  /** «Editar»: marks the question at `index` as the one the next send replaces. Refused while a turn runs. */
  beginEdit: (conversationId: string, index: number) => void;
  /** Esc / Cancelar: the box goes back to asking a new question. */
  cancelEdit: (conversationId: string) => void;
  /**
   * The send of an edited question: confirms once when turns follow it, deletes the thread from that
   * question on (disk, then memory), and asks `message` in its place. Resolves `false` when nothing
   * was sent — the user declined, or the cut failed (said in a toast) — and the box keeps its text
   * and the marker. Without a marker it is an ordinary `submit`. Queued messages stay queued behind.
   */
  submitEdit: (
    projectId: string,
    conversationId: string,
    message: string,
    opts?: { skill?: ChatSkillPick | null },
  ) => Promise<boolean>;
  /** «Volver a este punto»: the conversation as it was before the question at `index` — what an edit
   *  does, without sending anything. `false` when it was refused (a turn is running). */
  rewindTo: (projectId: string, conversationId: string, index: number) => Promise<boolean>;
  /** Sends the next queued message if the conversation is free and its queue is not held. */
  drainQueue: (conversationId: string, projectId?: string) => void;
  /** Lets a held queue go again, starting with its oldest message. `projectId` lets it send into a
   *  conversation this window holds no copy of (a queue restored after a stopped first turn). */
  resumeQueue: (conversationId: string, projectId?: string) => void;
  /** Takes one message out of the queue — for good, or to be edited in the box. */
  takeQueued: (conversationId: string, itemId: string) => QueuedChatMessage | null;
  /** `/clear`: the next question in this conversation starts a fresh engine session — on every
   *  engine, since it is the app that simply stops passing the old session on. */
  clearContext: (conversationId: string) => void;
  /**
   * Makes sure a conversation is in memory, reading it back from disk when it is not (or when the
   * copy here may be stale). One still in flight, or never persisted, is left exactly as it is —
   * memory is its only copy. Adopts the engine session of the last turn so the CLI continues
   * where it left off.
   */
  ensureLoaded: (projectId: string, conversationId: string) => Promise<void>;
  /**
   * Folds turns another device added into a conversation this window is already holding.
   *
   * # Why this is append-only and not a reload
   *
   * The obvious implementation is `ensureLoaded`'s read, applied unconditionally. It is wrong here for a
   * reason `ensureLoaded` never has to face: this runs *unprompted*, off an event, while somebody may be
   * reading the transcript. Replacing the array would scroll the pane, drop a trace that is open,
   * and — if a turn were in flight — take the optimistic bubble off the screen and put it back a
   * second later. So only rows the session does not already have are added, in the order the backend
   * returned them, and a session mid-turn is left entirely alone until it settles.
   *
   * Dedup is by the persisted `created_at`: one stored row is one exchange, and both halves of a
   * locally-sent turn already carry the reply's own timestamp. The question bubble is stamped
   * client-side, which is exactly why the *assistant* messages are what the set is built from.
   *
   * A conversation this store has never opened is not loaded here — the Activity row is the honest
   * place for it, and opening that row reads it from disk anyway.
   */
  reconcile: (projectId: string, conversationId: string) => Promise<void>;
  /** Forgets a conversation entirely — for one deleted from history, which has nothing left to
   * come back to. */
  discard: (conversationId: string) => void;
  /** Pins a conversation to an engine (the composer's chip). */
  setEngine: (conversationId: string, engine: ChatEngine) => void;
  /** Hands back a question that was stopped before it ran, once. */
  takeRestored: (conversationId: string) => string | null;
  /** The conversations open in assistant tabs, which the memory cap must never collapse. */
  setPinned: (conversationIds: string[]) => void;
}

/**
 * The engine a conversation's next turn should run on: what was picked for it, else what its last
 * answer ran on — a conversation stays on its engine even if the routing changes under it — else
 * nothing, which leaves a brand-new conversation to the chat routing.
 */
export function engineFor(session: ChatSession | undefined, picked: ChatEngine | undefined): ChatEngine | null {
  if (picked) return picked;
  const last = [...(session?.messages ?? [])].reverse().find((m) => m.role === "assistant" && m.provider);
  return last?.provider ? { provider: last.provider, model: last.model ?? "" } : null;
}

/** Takes the question at `index` and everything after it out of a conversation, on disk and here.
 *  Shared by «Editar y reenviar», which asks something in its place, and «Volver a este punto». */
async function cutChat(
  set: (change: (s: ChatState) => Partial<ChatState>) => void,
  get: () => ChatState,
  projectId: string,
  conversationId: string,
  index: number,
): Promise<boolean> {
  const current = get().byConversation[conversationId];
  if (
    !current ||
    current.sending ||
    current.messages[index]?.role !== "user"
  )
    return false;
  // Disk first: if the cut is refused (a turn is running in another window) the transcript must
  // keep what the store still holds.
  const cutRowId = editPlan(current.messages, index).cutRowId;
  if (current.persisted && cutRowId) {
    try {
      await truncateChatFrom(projectId, conversationId, cutRowId);
    } catch (e) {
      pushErrorToast(String(e));
      return false;
    }
  }
  // Bumped before the state changes, so a `reconcile` that read the disk before the cut cannot
  // add the removed rows back when it lands.
  truncationEpoch.set(
    conversationId,
    (truncationEpoch.get(conversationId) ?? 0) + 1,
  );
  const resetsBefore = current.messages[index].contextReset === true;
  set((s) => {
    const live = s.byConversation[conversationId];
    if (!live) return s;
    return {
      editing: { ...s.editing, [conversationId]: undefined },
      byConversation: {
        ...s.byConversation,
        [conversationId]: {
          ...live,
          messages: live.messages.slice(0, index),
          // The session holds the removed turns; with none, the backend replays the survivors.
          sessionId: null,
          contextTokens: null,
          // A `/clear` that preceded the edited question still precedes its replacement.
          resetPending: resetsBefore,
          updatedAt: Date.now(),
        },
      },
    };
  });
  return true;
}

export const useChatStore = create<ChatState>((set, get) => ({
  byConversation: {},
  pauses: {},

  loadPause: async (conversationId) => {
    const pause = await repoChatPause(conversationId).catch(() => null);
    set((s) => ({ pauses: { ...s.pauses, [conversationId]: pause } }));
  },

  pause: (conversationId) => {
    const runId = get().byConversation[conversationId]?.runId;
    if (!runId) return;
    pausing.add(conversationId);
    void useAiRunStore.getState().pause(runId);
  },

  sendQueuedNow: (projectId, conversationId, itemId) => {
    const session = get().byConversation[conversationId];
    if (!session?.sending) {
      const taken = takeQueuedChatMessage(queueOf(conversationId), itemId);
      if (!taken) return;
      releaseChatQueue(queueOf(conversationId));
      get().send(projectId, conversationId, taken.text, taken.skill ?? null, taken.attachments ?? []);
      return;
    }
    const runId = session.runId;
    if (!runId || sendNowAfterPause.has(conversationId)) return;
    const key = queueOf(conversationId);
    const item = queuedMessages(key).find((queued) => queued.id === itemId);
    if (!item) return;
    void retractQueued(item).then((retracted) => {
      if (!retracted) {
        pushInfoToast(translate("chat.queueSteerTooLate"));
        return;
      }
      const live = get().byConversation[conversationId];
      if (!live?.sending) {
        get().sendQueuedNow(projectId, conversationId, itemId);
        return;
      }
      if (live.runId !== runId || sendNowAfterPause.has(conversationId)) return;
      sendNowAfterPause.set(conversationId, { projectId, itemId });
      get().pause(conversationId);
    });
  },

  continuePaused: async (projectId, conversationId) => {
    await get().ensureLoaded(projectId, conversationId);
    const session = get().byConversation[conversationId];
    if (!session || session.sending) return;
    // The backend clears the mark as the turn starts; cleared here too so the banner goes on the click.
    set((s) => ({ pauses: { ...s.pauses, [conversationId]: null } }));
    releaseChatQueue(queueOf(conversationId));
    get().send(projectId, conversationId, translate("chat.pause.continueMessage"), null, []);
  },

  armPause: async (conversationId, resumeAt) => {
    await repoChatPauseArm(conversationId, resumeAt);
    set((s) => {
      const pause = s.pauses[conversationId];
      return pause ? { pauses: { ...s.pauses, [conversationId]: { ...pause, resumeAt } } } : {};
    });
  },

  dismissPause: async (conversationId) => {
    resolveNotification(sessionPauseKey(conversationId));
    await repoChatPauseClear(conversationId);
    set((s) => ({ pauses: { ...s.pauses, [conversationId]: null } }));
  },
  engineByConversation: {},
  effortByConversation: {},
  planByConversation: {},
  guideByConversation: {},
  permissionsByConversation: {},
  subagentsByConversation: {},
  reposByConversation: {},
  attachments: {},
  editing: {},

  attachFilePath: async (conversationId, sourcePath) => {
    try {
      const file = await repoChatAttachFile(conversationId, sourcePath);
      set((s) => ({ attachments: { ...s.attachments, [conversationId]: [...(s.attachments[conversationId] ?? []), file] } }));
      return file;
    } catch (e) {
      pushErrorToast(String(e));
      return null;
    }
  },

  attachFileBytes: async (conversationId, name, data) => {
    try {
      const file = await repoChatAttachBytes(conversationId, name, Array.from(data));
      set((s) => ({ attachments: { ...s.attachments, [conversationId]: [...(s.attachments[conversationId] ?? []), file] } }));
      return file;
    } catch (e) {
      pushErrorToast(String(e));
      return null;
    }
  },

  removeAttachment: (conversationId, attachmentId) => {
    set((s) => ({
      attachments: {
        ...s.attachments,
        [conversationId]: (s.attachments[conversationId] ?? []).filter((file) => file.id !== attachmentId),
      },
    }));
    // Best effort: a copy that could not be deleted is swept with the conversation.
    void repoChatRemoveAttachment(conversationId, attachmentId).catch(() => {});
  },

  retryTurn: (conversationId) => {
    const session = get().byConversation[conversationId];
    if (!session?.sending || !session.runId) return;
    retryAfterStop.add(conversationId);
    void useAiRunStore.getState().cancel(session.runId);
  },

  discardQueued: (conversationId, itemId) => {
    const taken = takeQueuedChatMessage(queueOf(conversationId), itemId);
    for (const file of taken?.attachments ?? []) void repoChatRemoveAttachment(conversationId, file.id).catch(() => {});
  },

  discardAllQueued: (conversationId) => {
    // Discarding one row deletes its copies; discarding them all used to leave every copy on disk,
    // where the next load offered them back on the composer as staged files.
    for (const item of dropChatQueue(queueOf(conversationId)))
      for (const file of item.attachments ?? []) void repoChatRemoveAttachment(conversationId, file.id).catch(() => {});
  },

  editQueued: (conversationId, itemId) => {
    const taken = takeQueuedChatMessage(queueOf(conversationId), itemId);
    if (taken?.attachments?.length) restageFiles(conversationId, taken.attachments);
    return taken;
  },

  send: (projectId, conversationId, message, skill, filesArg) => {
    const trimmed = message.trim();
    if (!trimmed) return;

    // The conversation id is the tab's, minted when the tab was opened — so every turn files under
    // one activity, and a new chat is simply a tab whose conversation has no turns yet.
    const existing = get().byConversation[conversationId] ?? null;
    // Only this conversation's own turn blocks — another chat of the same project being mid-answer
    // (or queued) is exactly the case this store exists to allow.
    if (existing?.sending) return;

    // The images go with this question: a queued one names its own, otherwise the composer's staged
    // ones are taken off the box now — they are the ingredients of the message being sent.
    const files = filesArg ?? get().attachments[conversationId] ?? [];
    if (!filesArg && files.length > 0) set((s) => ({ attachments: { ...s.attachments, [conversationId]: [] } }));

    // A reopened conversation whose history is still being read: sent from an empty copy, the turn
    // would go out with no session (the engine forgets the thread) and the read, landing after it,
    // would be skipped — then appended *after* the new turn by a later reconcile. It waits instead.
    const loading = historyLoads.get(conversationId);
    if (!existing && loading) {
      void loading.then(() => get().send(projectId, conversationId, message, skill, files));
      return;
    }
    cancelQuotaResume(queueOf(conversationId));
    // Any next turn answers a session-limit pause, whatever it says (`chat_pause.rs`).
    resolveNotification(sessionPauseKey(conversationId));

    // Asking a question is the strongest possible "I am using this one", so it counts for the
    // memory cap's recency just as opening it does.
    touchConversation(conversationId);
    const base = existing ?? newSession(projectId, conversationId);
    const runId = newRunId("chat");
    // Read when the turn goes out, not when it was typed: a queued question takes the mode the
    // composer is in by the time its turn comes.
    const plan = get().planByConversation[conversationId] ?? false;
    const guide = plan && (get().guideByConversation[conversationId] ?? false);
    // The repository's own workspace, read once here and carried by everything this turn raises —
    // the status-bar row, and both notifications below. Deliberately not re-derived when the reply
    // lands: this store is built around an answer arriving while the user is looking somewhere
    // else, so by then "which workspace is in front" is a different question with a different
    // answer. `null` only for a repository whose workspace list was never loaded.
    const workspaceId = useWorkspaceStore.getState().workspaceOfProject(projectId);
    // The question, not the conversation: a chat run is identified by what was just asked, and a
    // brand-new conversation has no title yet to name it by. No view — the assistant is a rail over
    // whichever one the user is on, and an answer is not a reason to move them off it.
    useAiRunStore.getState().start(runId, {
      kindKey: "agents.liveKindChat",
      detail: trimmed,
      target: {
        openAiPanel: true,
        projectId,
        select: { kind: "chatConversation", id: conversationId },
      },
      workspaceId,
    });

    const now = Date.now();
    set((s) => ({
      byConversation: {
        ...s.byConversation,
        [conversationId]: {
          ...base,
          // Stamped client-side: the turn isn't persisted until the reply lands, and the question
          // was asked now, not whenever the engine finishes answering it.
          messages: [
            ...base.messages,
            {
              role: "user",
              content: trimmed,
              createdAt: new Date().toISOString(),
              contextReset: base.resetPending && base.messages.length > 0 ? true : undefined,
              skill: skill?.name,
              attachments: files.length > 0 ? files : undefined,
              plan: plan || undefined,
              guide: guide || undefined,
            },
          ],
          resetPending: false,
          title: base.title || liveTitle(trimmed),
          sending: true,
          runId,
          runStartedAt: now,
          updatedAt: now,
          streamText: "",
          restored: null,
        },
      },
    }));
    runToConversation.set(runId, conversationId);
    ensureDeltaListener();
    ensureSteerListener();

    /** Writes the outcome into *this* conversation, wherever the user happens to be looking. The
     * active pointer is never touched here — moving the panel out from under someone because a
     * background answer arrived is the bug this whole store is shaped to avoid. */
    const settle = (patch: (session: ChatSession) => ChatSession) => {
      set((s) => {
        const current = s.byConversation[conversationId];
        // Gone means the user deleted it while it ran; there is nothing to file the answer under.
        if (!current) return s;
        return { byConversation: { ...s.byConversation, [conversationId]: patch(current) } };
      });
    };

    // No agent *role*: that is what the Agents view is for. The override carries only the engine —
    // the one picked in this conversation's chip, or the one it has been answering on.
    const engine = engineFor(base, get().engineByConversation[conversationId]);
    const agent = engine ? { provider: engine.provider, model: engine.model, prompt: "", account: engine.account ?? null } : null;
    void whenRepoFree(projectId, runId, () =>
      sendChatMessage(
        projectId,
        trimmed,
        // `/clear` is exactly this: no session handed on, so the engine starts a fresh one.
        base.resetPending ? null : base.sessionId,
        conversationId,
        runId,
        agent,
        true,
        skill ?? null,
        files.map((file) => file.id),
        get().effortByConversation[conversationId] ?? null,
        plan,
        collectEditorContext(projectId, trimmed),
        permissionsArg(get().permissionsByConversation[conversationId], plan),
        subagentsArg(get().subagentsByConversation[conversationId]),
        reposArg(projectId, get().reposByConversation[conversationId]),
        guide,
      ),
    )
      .then((reply) => {
        // What it read mid-turn leaves the queue before anything advances it, and what it did not
        // read waits for the next turn like any queued message.
        addSteersToQuestion(conversationId, settleSteers(queueOf(conversationId), runId, reply.steered));
        // The live log is already in memory and formatted; attaching it to the message is what
        // keeps "what did it do?" answerable after the run ends, without a second round trip.
        // A copy, never the store's own array — see `snapshotTrace`.
        const trace = snapshotTrace(runId);
        settle((session) => ({
          ...session,
          messages: [
            ...markAccountBreak(session.messages, reply.account_changed ? { provider: reply.provider, accountId: reply.account_id ?? null } : null),
            {
              role: "assistant",
              content: reply.text,
              responseTimeMs: reply.response_time_ms,
              createdAt: reply.created_at,
              provider: reply.provider,
              model: reply.model ?? undefined,
              engineVersion: reply.engine_version ?? undefined,
              ...(reply.account_id !== undefined ? { accountId: reply.account_id ?? null } : {}),
              trace: trace.length > 0 ? trace : undefined,
              plan: plan || undefined,
              guide: guide || undefined,
              changes: parseTurnChanges(reply.checkpoint),
              usage: reply.usage ?? undefined,
              engineCompaction: parseEngineCompaction(reply.engine_compaction),
              context:
                reply.context && reply.context.length > 0
                  ? reply.context
                  : undefined,
            },
          ],
          sessionId: reply.session_id,
          model: reply.model ?? session.model,
          // A `/context` or `/usage` asked the model nothing: the figure before it still holds,
          // where dropping it fell back to the transcript's estimate, a fraction of the real prompt.
          // After the engine compacted, the figure before it is the session it threw away.
          contextTokens:
            reply.context_tokens ?? (!reply.engine_compaction && leavesContextAsIs(trimmed) ? session.contextTokens : null),
          sending: false,
          runId: null,
          runStartedAt: null,
          updatedAt: Date.now(),
          persisted: true,
          streamText: "",
        }));
        void useChatHistoryStore.getState().load(projectId);
        // Said only when a memory was really saved — never to suggest the model itself learned.
        if (reply.learned_memory) pushSuccessToast(translate(learnedKey(reply.learned_outcome), { title: reply.learned_memory }));
        // The turn is persisted by the time this resolves, so a phone can go and read it. Nothing
        // about a chat turn moves a byte on disk, and its output stream is one no phone subscribes
        // to unless it already knows the run — so this emit is the only thing that tells one the
        // transcript grew.
        notifyStateChange("chat", projectId, conversationId);
        // This store is explicitly built around an answer arriving while the user is looking
        // somewhere else (see `settle` above), which is exactly when nobody sees the reply land.
        notify({
          source: "chat",
          titleKey: "notifications.chatDone",
          // Straight to the conversation the reply landed in, not just to the panel: the rail may
          // well be showing another chat, a pull request or an analysis by now.
          target: {
            openAiPanel: true,
            projectId,
            select: { kind: "chatConversation", id: conversationId },
          },
          // The workspace stamped when the question was asked, not whichever one is in front when
          // the answer lands: an answer arriving while the user is elsewhere is precisely what this
          // store is for.
          workspaceId,
          status: "success",
          detail: base.title || liveTitle(trimmed),
          // Read as it landed when the conversation is the one on screen; several unread answers
          // of the same conversation regroup into one row.
          key: chatReplyKey(conversationId),
          seenHere: assistantChatOnScreen("panel", conversationId, workspaceId),
        });
        // An answer means the login works again.
        resolveNotification(signInKey(conversationId));
        // Read aloud when the user asked for answers to be (Settings › Voz y sonido).
        speakAnswer(plainReply(reply.text), workspaceId ?? null);
        const sendNow = sendNowAfterPause.get(conversationId);
        sendNowAfterPause.delete(conversationId);
        const waiting = queuedMessages(queueOf(conversationId));
        const sendNowWaiting = waiting.some((item) => item.id === sendNow?.itemId);
        if (sendNow && sendNowWaiting) {
          get().sendQueuedNow(sendNow.projectId, conversationId, sendNow.itemId);
          return;
        }
        // A pause can land as a normal answer rather than a cancellation (the CLI hands back what
        // it had when its background work was stopped): the queue still waits, like after a Stop.
        if (pausing.delete(conversationId)) {
          holdChatQueue(queueOf(conversationId), "stopped");
          void get().loadPause(conversationId);
          if (guardPaused.delete(conversationId)) void fileSessionPause(projectId, conversationId, workspaceId, base.title || liveTitle(trimmed));
          return;
        }
        // Past the user's own line (the threshold in the meter's card), Claude's own `/compact`
        // goes next, ahead of anything queued — the button's path, run by itself. Never after a
        // `/compact`: the session it leaves still carries the CLI's own prompt, and a line set
        // below that would otherwise compact the summary again, forever.
        if (
          reply.provider === "claude" &&
          !trimmed.startsWith("/compact") &&
          passesCompactThreshold(reply.context_tokens, usePreferencesStore.getState().chatCompactThresholdK)
        ) {
          get().send(projectId, conversationId, "/compact", null, []);
          return;
        }
        // The conversation is free: what was written while this answer was produced goes next.
        get().drainQueue(conversationId);
      })
      .catch((e) => {
        settleSteers(queueOf(conversationId), runId, undefined);
        // Nothing queued behind this turn is sent on a failure or a Stop — whichever branch below
        // this is, it is not an answer to build the next question on. The queue is held and says
        // so; a question that never ran goes back to the box as before.
        holdChatQueue(queueOf(conversationId), isCancellation(e) ? "stopped" : "error");
        // Stopped while it was still waiting for the repository: it never ran, so there is nothing
        // to file — the question goes back into the composer it was typed in.
        if (isQueuedCancellation(e)) {
          settle((session) => ({
            ...session,
            messages: session.messages.slice(0, -1),
            sending: false,
            runId: null,
            runStartedAt: null,
            updatedAt: Date.now(),
            streamText: "",
            restored: trimmed,
          }));
          if (files.length > 0) restageFiles(conversationId, files);
          retryAfterStop.delete(conversationId);
          return;
        }
        // The repository stayed busy for longer than the queue will wait. The turn never reached an
        // engine: nothing was recorded, nothing was edited, so filing it as a red failure bubble
        // would be a lie — the question is taken back out and the reason is said once, in passing.
        if (isRepoBusy(e)) {
          settle((session) => ({
            ...session,
            messages: session.messages.slice(0, -1),
            sending: false,
            runId: null,
            runStartedAt: null,
            updatedAt: Date.now(),
            streamText: "",
            restored: trimmed,
          }));
          if (files.length > 0) restageFiles(conversationId, files);
          pushErrorToast(translate("agents.busyInRepo", { name: repoNameFromBusy(String(e)) }));
          return;
        }
        const cancelled = isCancellation(e);
        // A pause: its mark (and the session to carry on in) is on disk now — the banner reads it.
        if (pausing.delete(conversationId) && cancelled) {
          void get().loadPause(conversationId);
          // Paused by the session guard, not by a click: nobody may be looking, and the turn waits
          // on a choice — the lighter model, or carrying on as it was.
          if (guardPaused.delete(conversationId)) void fileSessionPause(projectId, conversationId, workspaceId, base.title || liveTitle(trimmed));
        }
        guardPaused.delete(conversationId);
        let quotaScheduled: Promise<void> = Promise.resolve();
        if (!cancelled) {
          const failureText = String(e);
          quotaScheduled = scheduleQuotaResumeIfLimited(failureText, {
            queueKey: queueOf(conversationId),
            surface: REPO_CHAT_RESUME_SURFACE,
            conversationId,
            ownerId: projectId,
            retry: { text: trimmed, attachments: files.length > 0 ? files : undefined, skill: skill ?? undefined },
          });
        }
        const sendNow = sendNowAfterPause.get(conversationId);
        sendNowAfterPause.delete(conversationId);
        const trace = snapshotTrace(runId);
        settle((session) => ({
          ...session,
          // The failure joins the transcript rather than sitting in a separate banner that the
          // next message would wipe. The backend persists it too, so it's still here tomorrow.
          // Raw text is kept so the bubble can re-parse the quota marker. A turn the user stopped
          // isn't a failure, so it's flagged separately.
          // A rejected turn carries no reply to read the persisted timestamp from, so it's
          // stamped locally — off from the recorded row by the milliseconds of the IPC hop.
          messages: [
            ...session.messages,
            cancelled
              ? {
                  role: "assistant",
                  content: "",
                  isCancelled: true,
                  createdAt: new Date().toISOString(),
                  trace: trace.length > 0 ? trace : undefined,
                }
              : {
                  role: "assistant",
                  content: String(e),
                  isError: true,
                  createdAt: new Date().toISOString(),
                  trace: trace.length > 0 ? trace : undefined,
                },
          ],
          sending: false,
          runId: null,
          runStartedAt: null,
          updatedAt: Date.now(),
          streamText: "",
          // A stopped turn is never written to disk, so the conversation stays unpersisted and
          // must not be reconciled against the history list.
          persisted: session.persisted || !cancelled,
        }));
        // «Enviar ahora»: the pause has landed, so the message that asked for it goes now, ahead of
        // the rest of the queue. Not after a failure that was not the pause: the queue holds then.
        if (sendNow && cancelled) {
          void get()
            .loadPause(conversationId)
            .finally(() => {
              const taken = takeQueuedChatMessage(queueOf(conversationId), sendNow.itemId);
              if (!taken) return;
              releaseChatQueue(queueOf(conversationId));
              set((s) => ({ pauses: { ...s.pauses, [conversationId]: null } }));
              get().send(sendNow.projectId, conversationId, taken.text, taken.skill ?? null, taken.attachments ?? []);
            });
        }
        // What the stopped or failed turn left changed on disk: attached to the bubble just filed, so
        // the review under it appears like a finished turn's, and keyed to the stored row so a
        // reload does not draw it twice. Best effort — no changes (or no answer) is no review.
        void chatFailedTurnChanges(conversationId, now)
          .then((failed) => {
            if (!failed) return;
            const changes = parseTurnChanges(failed.checkpoint);
            settle((session) => {
              const at = session.messages.length - 1;
              const last = session.messages[at];
              if (
                !last ||
                last.role !== "assistant" ||
                !(last.isCancelled || last.isError) ||
                last.rowId
              )
                return session;
              const messages = session.messages.slice();
              messages[at] = { ...last, rowId: failed.message_id, changes };
              return { ...session, messages, persisted: true };
            });
          })
          .catch(() => {});
        // The failed turn was logged server-side — pick it up so it shows in the activity list.
        if (!cancelled) {
          void useChatHistoryStore.getState().load(projectId);
          // Persisted for the same reason the activity list is reloaded: a failure is a row too,
          // and a phone's copy of the transcript is as stale after one as after a success.
          notifyStateChange("chat", projectId, conversationId);
          const failureText = String(e);
          const target = {
            openAiPanel: true,
            projectId,
            select: { kind: "chatConversation" as const, id: conversationId },
          };
          const detail = base.title || liveTitle(trimmed);
          // Filed once the quota check has answered: a turn that will be retried by itself when the
          // limit reopens is a wait, not a failure.
          void quotaScheduled
            .catch(() => undefined)
            .then(() => {
              if (hasQuotaResume(queueOf(conversationId))) {
                notify({
                  source: "chat",
                  titleKey: "notifications.chatQuotaWaiting",
                  target,
                  workspaceId,
                  status: "warning",
                  detail,
                  key: quotaResumeKey(conversationId),
                });
                return;
              }
              const signIn = isSignInFailure(failureText);
              notify({
                source: "chat",
                titleKey: signIn ? "notifications.chatSignIn" : "notifications.chatFailed",
                target,
                workspaceId,
                status: signIn ? "action" : "error",
                detail,
                key: signIn ? signInKey(conversationId) : undefined,
                seenHere: !signIn && assistantChatOnScreen("panel", conversationId, workspaceId),
              });
            });
        }
        // A stop that was a retry: the same question again, as it was asked. The queue the stop
        // just held is let go first — a retry is the user carrying on, not pausing.
        if (retryAfterStop.delete(conversationId) && cancelled) {
          releaseChatQueue(queueOf(conversationId));
          get().send(projectId, conversationId, trimmed, skill ?? null, files);
        }
      })
      .finally(() => {
        // A retry asked for as the turn finished on its own is not a retry of the next Stop.
        retryAfterStop.delete(conversationId);
        sendNowAfterPause.delete(conversationId);
        // Nor is a pause that came too late: the turn answered, and there is nothing to carry on.
        pausing.delete(conversationId);
        guardPaused.delete(conversationId);
        runToConversation.delete(runId);
        useAiRunStore.getState().finish(runId);
      });
  },

  submit: (projectId, conversationId, message, opts) => {
    const trimmed = message.trim();
    if (!trimmed) return;
    const key = queueOf(conversationId);
    const command = opts?.command;
    const busy = get().byConversation[conversationId]?.sending ?? false;
    if (!busy && queuedMessages(key).length === 0 && !hasQuotaResume(key)) {
      if (command?.id === "clear") get().clearContext(conversationId);
      else get().send(projectId, conversationId, trimmed, opts?.skill ?? null, opts?.files);
      return;
    }
    // A queued question takes the staged images with it, like its skill: they were part of what was
    // written, and the box is free for the next message. One that names its own files keeps them.
    const files = opts?.files ?? (command ? [] : (get().attachments[conversationId] ?? []));
    if (!opts?.files && files.length > 0) set((s) => ({ attachments: { ...s.attachments, [conversationId]: [] } }));
    enqueueChatMessage(key, {
      text: trimmed,
      skill: command ? null : (opts?.skill ?? null),
      command,
      attachments: files.length > 0 ? files : undefined,
    });
    // The turn that is running may read it in its next step (`chatQueueStore`'s offers).
    const running = get().byConversation[conversationId]?.runId;
    if (busy && running) void offerQueueToTurn(key, running, { filesIn: "repo", conversationId });
    // A no-op while the turn runs. When the conversation is idle behind a held queue, queuing
    // released it, and the oldest message goes now.
    get().drainQueue(conversationId, projectId);
  },

  beginEdit: (conversationId, index) => {
    const session = get().byConversation[conversationId];
    if (!session || session.sending || session.messages[index]?.role !== "user")
      return;
    const fromTurn =
      session.messages.slice(0, index).filter((m) => m.role === "user").length +
      1;
    set((s) => ({
      editing: { ...s.editing, [conversationId]: { index, fromTurn } },
    }));
  },

  cancelEdit: (conversationId) => {
    if (!get().editing[conversationId]) return;
    set((s) => ({ editing: { ...s.editing, [conversationId]: undefined } }));
  },

  submitEdit: (projectId, conversationId, message, opts) =>
    guardedEdit(conversationId, async () => {
      const edit = get().editing[conversationId];
      const session = get().byConversation[conversationId];
      // No marker, or the question it named is gone (another window's change): an ordinary send.
      if (!edit || !session || session.messages[edit.index]?.role !== "user") {
        get().cancelEdit(conversationId);
        get().submit(projectId, conversationId, message, opts);
        return true;
      }
      // A turn started meanwhile (a queued message went out): nothing can be cut under it.
      if (session.sending) {
        pushErrorToast(translate("chat.editBusy"));
        return false;
      }
      const plan = editPlan(session.messages, edit.index);
      if (plan.laterTurns > 0) {
        const ok = await confirmAction(
          translate("chat.editReplaceConfirm", { count: plan.laterTurns }),
          true,
          translate("chat.editReplaceAction"),
        );
        if (!ok) return false;
      }
      if (!(await cutChat(set, get, projectId, conversationId, edit.index))) return false;
      get().send(projectId, conversationId, message, opts?.skill ?? null);
      return true;
    }),

  rewindTo: (projectId, conversationId, index) =>
    guardedEdit(conversationId, async () => {
      if (get().byConversation[conversationId]?.sending) {
        pushErrorToast(translate("chat.editBusy"));
        return false;
      }
      if (!(await cutChat(set, get, projectId, conversationId, index))) return false;
      // A paused turn that was just undone has nothing left to carry on.
      if (get().pauses[conversationId]) await get().dismissPause(conversationId).catch(() => {});
      return true;
    }),

  drainQueue: (conversationId, projectIdArg) => {
    const session = get().byConversation[conversationId];
    if (session?.sending) return;
    // No copy in memory is not «nothing to send to»: a first turn stopped before anything was
    // written leaves no conversation on disk, while its queue is restored as held. With the
    // repository known, `send` starts the conversation the queue belongs to.
    const projectId = session?.projectId ?? projectIdArg;
    if (!projectId) return;
    // A history read still in flight: the queue goes once it lands, so its first message does not
    // start from an empty conversation (see `historyLoads`).
    const loading = historyLoads.get(conversationId);
    if (!session && loading) {
      void loading.then(() => get().drainQueue(conversationId, projectId));
      return;
    }
    const key = queueOf(conversationId);
    // A queued `/clear` is instantaneous — it only marks the next question as a fresh start — so it
    // is applied and the queue moves straight on to that question.
    for (let next = shiftChatQueue(key); next; next = shiftChatQueue(key)) {
      if (next.command?.id === "clear") {
        get().clearContext(conversationId);
        continue;
      }
      get().send(projectId, conversationId, next.text, next.skill ?? null, next.attachments ?? []);
      return;
    }
  },

  resumeQueue: (conversationId, projectId) => {
    releaseChatQueue(queueOf(conversationId));
    get().drainQueue(conversationId, projectId);
  },

  takeQueued: (conversationId, itemId) => {
    const key = queueOf(conversationId);
    // One offered to the running turn is taken back from it too — unless it already reached the
    // model, which then reads it and the question shows it.
    void retractQueued(queuedMessages(key).find((item) => item.id === itemId) ?? null).then((retracted) => {
      if (!retracted) pushInfoToast(translate("chat.queueSteerTooLate"));
    });
    return takeQueuedChatMessage(key, itemId);
  },

  ensureLoaded: async (projectId, conversationId) => {
    touchConversation(conversationId);
    void get().loadPause(conversationId);
    void loadConversationPrefs();
    void restoreStagedAttachments(conversationId);
    const cached = get().byConversation[conversationId];
    // The two cases where memory is the *only* copy, and pointing at it is the whole of the work.
    //
    // `sending`: the turn is in flight, so disk does not have it yet and re-reading would replace a
    // live transcript — run id, stop button and all — with the state it had before the question.
    // `!persisted`: nothing was ever written, by design (a stopped first turn, or one that errored),
    // so a read would come back empty and blank a conversation the user can still see.
    if (cached && (cached.sending || !cached.persisted)) {
      pruneConversations();
      return;
    }

    // A conversation this window already holds and has on disk is *merged*, never replaced. Reading it
    // back wholesale (the code below) rebuilds every message from the stored rows, and a stored row
    // knows nothing of what only memory has: stopped turns (the backend never writes them), the
    // plan flag behind «Ejecutar el plan», the chips of a live question and the context meter. That
    // is what reopening a tab used to wipe. `reconcile` is append-only — it still surfaces a turn
    // sent from a phone, which is why this re-reads at all — and leaves the rest as it was.
    if (cached) {
      await get().reconcile(projectId, conversationId);
      pruneConversations();
      return;
    }

    // A conversation this store has never held is read whole. Registered while it reads, so a
    // question sent meanwhile waits for it (`send`) instead of starting from nothing.
    const reading = Promise.all([
      getChatConversation(projectId, conversationId).catch(() => null),
      chatContextResets(projectId, conversationId).catch(() => null),
    ]);
    const settled = reading.then(() => undefined);
    historyLoads.set(conversationId, settled);
    let entries: Awaited<typeof reading>[0];
    let resets: Awaited<typeof reading>[1];
    try {
      [entries, resets] = await reading;
    } finally {
      // Cleared after the `set` below has run (a microtask later), so a send that was waiting
      // finds the loaded copy rather than racing it.
      void settled.then(() => {
        if (historyLoads.get(conversationId) === settled) historyLoads.delete(conversationId);
      });
    }
    // Nothing on disk under this id — a new chat whose first question has not been asked, which is
    // an empty conversation and nothing to read. Leaving the store alone is the right answer.
    if (!entries || entries.length === 0) return;
    // One stored row is one exchange, so both halves carry its timestamp — the question wasn't
    // recorded separately, and splitting hairs there would mean inventing a time.
    const messages = turnsToMessages(entries, resets?.turns);
    // Continuing a reopened conversation resumes the engine session its *last* turn ran under —
    // earlier ones are stale (a CLI can hand out a new token per turn), and turns recorded before
    // the two ids were separated have none at all, which just means the next message starts a
    // fresh engine session while still filing under this same conversation.
    const engineSession = entries.reduce<string | null>((last, e) => e.engine_session_id ?? last, null);
    const firstAt = entries[0]?.created_at;
    const lastAt = entries[entries.length - 1]?.created_at;
    set((s) => {
      // Re-checked after the await: a turn could have been *started* in this conversation while the
      // read was in flight, and the freshly loaded copy would clobber it. Only `sending` blocks now,
      // not mere presence — presence is the ordinary case since this re-reads what it holds.
      const live = s.byConversation[conversationId];
      if (live?.sending) return s;
      return {
        byConversation: {
          ...s.byConversation,
          [conversationId]: {
            ...newSession(projectId, conversationId),
            messages,
            sessionId: engineSession,
            // No model recorded for archived turns — the chip falls back to the configured
            // setting until this conversation gets a fresh reply. Unless this is a conversation
            // the memory cap collapsed a moment ago, or one still in memory from its own last
            // reply, either of which remembers what it was answering on.
            model: live?.model ?? modelOfCollapsed.get(conversationId) ?? null,
            title: liveTitle(entries[0]?.question ?? ""),
            createdAt: firstAt ? new Date(firstAt).getTime() : Date.now(),
            updatedAt: lastAt ? new Date(lastAt).getTime() : Date.now(),
            persisted: true,
            resetPending: resets?.pending ?? false,
          },
        },
      };
    });
    pruneConversations();
  },

  reconcile: async (projectId, conversationId) => {
    const before = get().byConversation[conversationId];
    if (!before || before.sending) return;
    const epoch = truncationEpoch.get(conversationId) ?? 0;

    const [entries, resets] = await Promise.all([
      getChatConversation(projectId, conversationId).catch(() => null),
      chatContextResets(projectId, conversationId).catch(() => null),
    ]);
    if (!entries || (truncationEpoch.get(conversationId) ?? 0) !== epoch)
      return;

    set((s) => {
      const session = s.byConversation[conversationId];
      // Re-checked after the await for the same reason `ensureLoaded` re-checks: a turn started in the
      // meantime owns this conversation, and its reply is about to land in it.
      if (!session || session.sending) return s;
      // A `/clear` typed in another window, or one a turn from there has used up: the disk's answer
      // is the one every window keeps.
      const resetPending = resets ? resets.pending : session.resetPending;
      const known = new Set(
        session.messages
          .filter((m) => m.role === "assistant" && m.createdAt !== undefined)
          .map((m) => m.createdAt),
      );
      const knownRows = new Set(
        session.messages.flatMap((m) => (m.rowId ? [m.rowId] : [])),
      );
      // A stopped or failed turn is filed locally the moment it ends, stamped with the clock here, and
      // stored under the backend's: neither the stamp nor (until `chatFailedTurnChanges` answered) the
      // id matches. Such a row adopts the oldest local bubble of its kind that has no row yet, instead
      // of being drawn a second time.
      const messages0 = session.messages.slice();
      const adopted = new Set<string>();
      for (const e of entries) {
        if (known.has(e.created_at) || knownRows.has(e.id)) continue;
        const stopped = isCancelledRow(e);
        if (!stopped && !e.is_error) continue;
        const at = messages0.findIndex(
          (m) =>
            m.role === "assistant" &&
            !m.rowId &&
            (stopped ? m.isCancelled : m.isError),
        );
        if (at < 0) continue;
        messages0[at] = {
          ...messages0[at],
          rowId: e.id,
          createdAt: e.created_at,
          changes: messages0[at].changes ?? parseTurnChanges(e.checkpoint),
        };
        adopted.add(e.id);
      }
      const added = entries.filter(
        (e) =>
          !known.has(e.created_at) &&
          !knownRows.has(e.id) &&
          !adopted.has(e.id),
      );
      if (added.length === 0) {
        if (resetPending === session.resetPending && adopted.size === 0)
          return s;
        return {
          byConversation: {
            ...s.byConversation,
            [conversationId]: {
              ...session,
              resetPending,
              messages: adopted.size > 0 ? messages0 : session.messages,
            },
          },
        };
      }
      // Mapped over the whole conversation and then cut, not over the new rows alone: whether a
      // turn changed account depends on the one before it, which this window may already hold.
      const all = turnsToMessages(entries, resets?.turns);
      const messages = entries.flatMap((e, i) =>
        added.includes(e) ? all.slice(i * 2, i * 2 + 2) : [],
      );
      return {
        byConversation: {
          ...s.byConversation,
          [conversationId]: {
            ...session,
            messages: [...messages0, ...messages],
            // The engine session moved with the turn that was just added, and this window is the one
            // that would `--resume` next. Left at the old token, the desk's next message would ask
            // the CLI to continue from before the phone's turn — the two clients would fork the
            // engine's context while sharing the transcript.
            sessionId: added.reduce<string | null>((last, e) => e.engine_session_id ?? last, session.sessionId),
            model: added[added.length - 1]?.model ?? session.model,
            persisted: true,
            updatedAt: Date.now(),
            resetPending,
          },
        },
      };
    });
  },

  discard: (conversationId) => {
    // Deleted from history: there is nothing left to reload, so the cap's bookkeeping about it
    // goes too rather than outliving the thing it describes — and so does anything still queued
    // for it, which has no conversation left to be sent to.
    recentConversations = recentConversations.filter((id) => id !== conversationId);
    modelOfCollapsed.delete(conversationId);
    dropChatQueue(queueOf(conversationId));
    set((s) => {
      const { [conversationId]: _session, ...byConversation } = s.byConversation;
      const { [conversationId]: _engine, ...engineByConversation } = s.engineByConversation;
      const { [conversationId]: _staged, ...attachments } = s.attachments;
      const { [conversationId]: _effort, ...effortByConversation } =
        s.effortByConversation;
      const { [conversationId]: _plan, ...planByConversation } =
        s.planByConversation;
      const { [conversationId]: _guide, ...guideByConversation } = s.guideByConversation;
      const { [conversationId]: _permissions, ...permissionsByConversation } =
        s.permissionsByConversation;
      const { [conversationId]: _subagents, ...subagentsByConversation } =
        s.subagentsByConversation;
      const { [conversationId]: _repos, ...reposByConversation } = s.reposByConversation;
      const { [conversationId]: _editing, ...editing } = s.editing;
      return {
        byConversation,
        engineByConversation,
        attachments,
        effortByConversation,
        planByConversation,
        guideByConversation,
        permissionsByConversation,
        subagentsByConversation,
        reposByConversation,
        editing,
      };
    });
    persistPrefs();
  },

  clearContext: (conversationId) => {
    const session = get().byConversation[conversationId];
    if (!session || session.sending) return;
    // Here at once — the composer says so, and a question queued right behind it goes out fresh
    // whatever the disk has heard yet — and on disk, so a restart, another window, a phone and a move
    // to the chat workspace keep the promise too. A conversation with nothing stored has no session
    // to leave behind, and nothing to write it against.
    set((s) => ({ byConversation: { ...s.byConversation, [conversationId]: { ...session, resetPending: true } } }));
    if (!session.persisted) return;
    void resetChatContext(session.projectId, conversationId)
      .then(() => notifyStateChange("chat", session.projectId, conversationId))
      .catch((error: unknown) => pushErrorToast(String(error)));
  },

  setEffort: (conversationId, effort) => {
    set((s) => ({
      effortByConversation: {
        ...s.effortByConversation,
        [conversationId]: effort,
      },
    }));
    persistPrefs();
  },

  setPlan: (conversationId, on) => {
    // The plan shortcut and «Ejecutar el plan» speak of plan mode alone: either way guide is off.
    set((s) => ({
      planByConversation: { ...s.planByConversation, [conversationId]: on },
      guideByConversation: { ...s.guideByConversation, [conversationId]: false },
    }));
    persistPrefs();
  },

  setMode: (conversationId, mode) => {
    const { plan, guide } = chatModeFlags(mode);
    set((s) => ({
      planByConversation: { ...s.planByConversation, [conversationId]: plan },
      guideByConversation: { ...s.guideByConversation, [conversationId]: guide },
    }));
    persistPrefs();
  },

  setPermissions: (conversationId, permissions) => {
    set((s) => ({
      permissionsByConversation: { ...s.permissionsByConversation, [conversationId]: permissions },
    }));
    persistPrefs();
  },

  setRepos: (conversationId, repos) => {
    set((s) => {
      const { [conversationId]: _old, ...rest } = s.reposByConversation;
      return { reposByConversation: repos && repos.length > 0 ? { ...rest, [conversationId]: repos } : rest };
    });
    persistPrefs();
  },

  setSubagents: (conversationId, subagents) => {
    set((s) => ({
      subagentsByConversation: { ...s.subagentsByConversation, [conversationId]: subagents },
    }));
    persistPrefs();
  },

  setEngine: (conversationId, engine) => {
    set((s) => ({
      engineByConversation: {
        ...s.engineByConversation,
        [conversationId]: engine,
      },
    }));
    persistPrefs();
  },

  takeRestored: (conversationId) => {
    const text = get().byConversation[conversationId]?.restored ?? null;
    if (text === null) return null;
    set((s) => {
      const session = s.byConversation[conversationId];
      return session ? { byConversation: { ...s.byConversation, [conversationId]: { ...session, restored: null } } } : s;
    });
    return text;
  },

  setPinned: (conversationIds) => {
    pinnedConversations = new Set(conversationIds);
  },
}));

/** A project's conversations that are still in memory this session, newest activity first.
 *
 * Activity lists these alongside the persisted rows, which is how a chat that is still answering
 * shows up as "running" at all — the backend only writes its row once the turn lands. */
export function liveSessionsOf(
  byConversation: Record<string, ChatSession>,
  projectId: string | null,
): ChatSession[] {
  if (!projectId) return EMPTY_LIVE;
  const sessions = Object.values(byConversation).filter((s) => s.projectId === projectId);
  return sessions.length === 0 ? EMPTY_LIVE : sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

// A tab running a turn or holding queued messages is never the one the tab cap closes: its state
// exists only in memory, and the strip would drop it without a word.
registerTabBusyProbe((tab) => {
  if (tab.kind !== "chat") return false;
  return (
    useChatStore.getState().byConversation[tab.conversationId]?.sending ===
      true || queuedMessages(queueOf(tab.conversationId)).length > 0
  );
});

export { EMPTY_CHAT, EMPTY_LIVE };

async function resumeRepoChatAfterQuota(entry: QuotaResumeEntry): Promise<void> {
  await useChatStore.getState().ensureLoaded(entry.ownerId, entry.conversationId);
  const session = useChatStore.getState().byConversation[entry.conversationId];
  if (!session || session.sending) return;
  const lastMessage = session.messages[session.messages.length - 1];
  const lastTurnFailed = lastMessage?.isError === true;
  if (!lastTurnFailed) return;
  requeueChatMessageFirst(entry.queueKey, entry.retry);
  useChatStore.getState().resumeQueue(entry.conversationId, entry.ownerId);
  // Replaces the "waiting for the limit" row: the same key, now saying it went on by itself.
  notify({
    source: "chat",
    titleKey: "notifications.chatQuotaResumed",
    target: { openAiPanel: true, projectId: entry.ownerId, select: { kind: "chatConversation", id: entry.conversationId } },
    workspaceId: useWorkspaceStore.getState().workspaceOfProject(entry.ownerId),
    status: "info",
    detail: session.title || undefined,
    key: quotaResumeKey(entry.conversationId),
  });
}

/** «Continuar con Sonnet» on a session-limit pause's row — the banner's lighter-model path. */
const CHAT_PAUSE_LIGHTER = "chat.sessionPause.lighter";

/**
 * A turn the session guard paused, filed as waiting on the user: the banner over the composer says
 * the same, but only to whoever is looking at that conversation.
 */
async function fileSessionPause(projectId: string, conversationId: string, workspaceId: string | null, detail: string): Promise<void> {
  const guard = useSessionGuardStore.getState();
  if (!guard.loaded) await guard.load().catch(() => undefined);
  const state = useChatStore.getState();
  const engine = engineFor(state.byConversation[conversationId], state.engineByConversation[conversationId]);
  const provider = engine?.provider ?? "";
  const lighter = isGuardProvider(provider) ? useSessionGuardStore.getState().settings[provider].target : null;
  const model = lighter ? guardModelLabel(provider, lighter) : "";
  notify({
    source: "chat",
    titleKey: lighter ? "notifications.sessionPaused" : "notifications.sessionPausedPlain",
    params: lighter ? { model } : undefined,
    detail,
    status: "action",
    key: sessionPauseKey(conversationId),
    target: { openAiPanel: true, projectId, select: { kind: "chatConversation", id: conversationId } },
    actions: [
      ...(lighter
        ? [{ id: CHAT_PAUSE_LIGHTER, labelKey: "sessionGuard.continueWith" as const, params: { model }, primary: true, data: { projectId, conversationId, model: lighter } }]
        : []),
      { id: "follow", labelKey: "notifications.go", primary: !lighter },
    ],
    workspaceId,
  });
}

registerNotificationAction(CHAT_PAUSE_LIGHTER, async (item, action) => {
  const { projectId, conversationId, model } = action.data ?? {};
  if (!projectId || !conversationId || !model) return;
  await useChatStore.getState().ensureLoaded(projectId, conversationId);
  const state = useChatStore.getState();
  const session = state.byConversation[conversationId];
  const picked = state.engineByConversation[conversationId];
  const engine = engineFor(session, picked);
  if (!engine || session?.sending) return;
  // The account stays the one it ran as: a lighter model of the same login, as the banner offers.
  const ranAs = [...(session?.messages ?? [])].reverse().find((m) => m.role === "assistant" && m.accountId !== undefined)?.accountId;
  state.setEngine(conversationId, { provider: engine.provider, model, account: picked?.account ?? ranAs ?? null });
  if (engine.model) await useSessionGuardStore.getState().setSwitched(`panel::${projectId}::${conversationId}`, engine.model);
  await useChatStore.getState().continuePaused(projectId, conversationId);
  await followNotification(item);
});

registerQuotaResumeHandler(REPO_CHAT_RESUME_SURFACE, resumeRepoChatAfterQuota);

// «Pausar antes de agotar la sesión» (`session_guard.rs`): a turn the backend paused at the session
// threshold is marked as a pause here, as a click on «Pausar» marks it.
if (typeof window !== "undefined") {
  void listen<{ runId: string }>("ai-session-guard-paused", (event) => {
    const conversationId = runToConversation.get(event.payload.runId);
    if (conversationId && useChatStore.getState().byConversation[conversationId]?.runId === event.payload.runId) {
      pausing.add(conversationId);
      guardPaused.add(conversationId);
    }
  }).catch(() => undefined);
}
