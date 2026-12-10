import { create } from "zustand";
import type { ChatAttachment, SkillPick } from "../lib/tauri/chatCommands";
import { chatSteer, chatUnsteer, getSetting, setSetting } from "../lib/tauri/commands";
import { onAiSteer } from "../lib/tauri/events";
import { hasQuotaResume } from "./quotaResumeStore";

/**
 * Messages written while a conversation was still answering, waiting their turn.
 *
 * # Why a queue and not a refusal
 *
 * Both chats used to refuse a second message while a turn ran: the composer's Enter did nothing
 * and the send button had become Stop. That is the one-lease rule showing through — an engine
 * session resumes once at a time, so a conversation cannot run two turns — but the rule is about
 * *running*, not about *asking*. The desktop chat apps let you keep typing while the answer is
 * being written, and the thought you had halfway through reading it is exactly the one that is
 * gone if the box will not take it. So what is sent while a turn runs is kept here, in order, and
 * each message is sent the moment the conversation is free again.
 *
 * # Shared by both chats, driven by each
 *
 * The chat workspace (`conversationStore`) and the assistant's repository chat (`chatStore`) have
 * different turn machinery and different stores, and that is exactly why the queue is neither of
 * them: one implementation of what "in order", "held" and "released" mean is how the two surfaces
 * are guaranteed to agree. What each store owns is *when* to advance — it is the one that knows a
 * turn just landed, failed or was stopped — and *how* to send, which is its own `send`.
 *
 * # Held, never fired, after something went wrong
 *
 * A turn that failed or was stopped holds the rest of the queue ({@link QueueHold}). Firing the
 * next message anyway would answer a question built on an answer that never arrived — or, after a
 * Stop, keep spending on a conversation the user just tried to halt. Held messages stay visible
 * and each can still be edited or removed; resuming, or sending anything new, lets them go again.
 *
 * # Persisted, but never resumed by itself
 *
 * Like the composer's drafts, every chat's queue survives a restart (see {@link loadChatQueues}).
 * What is still here has not been sent to anyone — a message the engine read mid-turn leaves the
 * queue only once the backend has it on file (`steer_ledger`, written before the engine is handed
 * it) — but a restart is an interruption, so what comes back is held ({@link QueueHold}
 * `"restored"`) until the user sends or discards it.
 */

/** Which chat a queue belongs to. The two key their conversations with ids that cannot collide,
 *  but the prefix keeps a stray id from ever being read as the other surface's. */
export type ChatQueueSurface = "chat" | "panel";

/**
 * An app command that waits its turn instead of running at once.
 *
 * Only the ones that act on *what the next turn is sent*: `/compact` summarises the conversation
 * (so it has to see the answer still being written, and the messages queued before it), `/clear`
 * starts the engine's session over (so the questions queued before it keep the old one). The rest
 * — `/new`, `/export`, `/caveman`, `/branch` — never touch a turn in flight and run immediately;
 * see where each surface parses the line.
 */
export interface QueuedCommand {
  id: "compact" | "clear";
  args: string;
}

export interface QueuedChatMessage {
  /** Local only — a React key and what the row's buttons address. */
  id: string;
  /** What was typed, trimmed. For a command, the whole line (`/compact keep the paths`), so it
   *  reads in the list exactly as it was written and goes back into the box the same way. */
  text: string;
  /** The skill picked in the composer for this message. It was an ingredient of the message when
   *  it was written, so it travels with it rather than staying behind for the next one. */
  skill?: SkillPick | null;
  /** The chat workspace's staged files, taken off the composer with the message. Already on disk in
   *  the conversation's folder, which is why a queued message can carry them at all. */
  attachments?: ChatAttachment[];
  command?: QueuedCommand;
  queuedAt: number;
  /** The run this message was offered to mid-turn (`steer.rs`) — the model may read it in that
   *  turn. Window-lived: never persisted, and cleared when that turn stops listening. */
  steeredTo?: string;
  /** Handed to an engine mid-turn that never confirmed reading it, and put back here: it may have
   *  it already. Kept — and sent as the next turn, which is told so — rather than assumed read or
   *  unread. Persisted with the message. */
  delivery?: "uncertain";
}

/** Why a queue has stopped moving: the turn ahead of it failed, the user stopped it, or the app
 *  restarted with it non-empty. */
export type QueueHold = "error" | "stopped" | "restored";

interface ChatQueueState {
  /** First in, first out, per {@link chatQueueKey}. An absent key is an empty queue. */
  items: Record<string, QueuedChatMessage[]>;
  /** Queues that are waiting for the user rather than for a turn — absent means flowing. */
  held: Record<string, QueueHold>;
}

export const useChatQueueStore = create<ChatQueueState>(() => ({ items: {}, held: {} }));

/** One shared empty list, so a conversation with nothing queued hands every subscriber the same
 *  reference and a selector does not re-render on each store write. */
export const EMPTY_QUEUE: QueuedChatMessage[] = [];

/** The conversation a queue key belongs to — the part after the surface. */
function conversationOfKey(key: string): string {
  return key.slice(key.indexOf(":") + 1);
}

export function chatQueueKey(surface: ChatQueueSurface, conversationId: string): string {
  return `${surface}:${conversationId}`;
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** What is waiting in `key`'s queue, oldest first. */
export function queuedMessages(key: string): QueuedChatMessage[] {
  return useChatQueueStore.getState().items[key] ?? EMPTY_QUEUE;
}

export function queueHold(key: string): QueueHold | null {
  return useChatQueueStore.getState().held[key] ?? null;
}

/**
 * Adds a message to the end of `key`'s queue.
 *
 * **Also releases a held queue.** Writing a new message is the user sending again, and a queue
 * that stayed held behind it would leave the new message stuck behind a failure they have plainly
 * moved on from. It goes to the *end* all the same: what was queued first was asked first, and the
 * list on screen says so.
 */
export function enqueueChatMessage(
  key: string,
  entry: Omit<QueuedChatMessage, "id" | "queuedAt">,
): QueuedChatMessage {
  const item: QueuedChatMessage = { ...entry, id: `queued-${crypto.randomUUID()}`, queuedAt: Date.now() };
  useChatQueueStore.setState((s) => ({
    items: { ...s.items, [key]: [...(s.items[key] ?? EMPTY_QUEUE), item] },
    held: omit(s.held, key),
  }));
  return item;
}

/**
 * Puts a message back at the head of `key`'s queue — one that was taken off to be sent and never
 * reached an engine (the conversation was busy in another window). First, because it was next; and
 * without touching the hold, because whoever put it back is about to decide that.
 */
export function requeueChatMessageFirst(
  key: string,
  entry: Omit<QueuedChatMessage, "id" | "queuedAt">,
): void {
  const item: QueuedChatMessage = { ...entry, id: `queued-${crypto.randomUUID()}`, queuedAt: Date.now() };
  useChatQueueStore.setState((s) => ({ items: { ...s.items, [key]: [item, ...(s.items[key] ?? EMPTY_QUEUE)] } }));
}

/**
 * Takes the next message off `key`'s queue, or `null` when there is none — or when the queue is
 * held, which is the one place the hold is enforced: every surface advances through here, so none
 * of them can forget it.
 */
export function shiftChatQueue(key: string): QueuedChatMessage | null {
  const { items, held } = useChatQueueStore.getState();
  // Held, or waiting for a plan limit to reopen (`quotaResumeStore`): the failed message goes
  // first when it does, and these follow it in the order they were written.
  if (held[key] || hasQuotaResume(key)) return null;
  const list = items[key];
  if (!list || list.length === 0) return null;
  const [head, ...rest] = list;
  useChatQueueStore.setState((s) => ({
    items: rest.length > 0 ? { ...s.items, [key]: rest } : omit(s.items, key),
  }));
  return head;
}

/**
 * Removes one message from `key`'s queue and hands it back — for the row's remove and edit
 * buttons. A queue emptied this way is no longer held: there is nothing left to hold, and a hold
 * that outlived its messages would silently hold back the next one written.
 */
export function takeQueuedChatMessage(key: string, id: string): QueuedChatMessage | null {
  const list = useChatQueueStore.getState().items[key] ?? EMPTY_QUEUE;
  const taken = list.find((item) => item.id === id) ?? null;
  if (!taken) return null;
  const rest = list.filter((item) => item.id !== id);
  useChatQueueStore.setState((s) => ({
    items: rest.length > 0 ? { ...s.items, [key]: rest } : omit(s.items, key),
    held: rest.length > 0 ? s.held : omit(s.held, key),
  }));
  return taken;
}

/** Holds `key`'s queue — only when there is something in it, since an empty queue has nothing to
 *  hold back and the mark would outlive the reason for it. */
export function holdChatQueue(key: string, why: QueueHold): void {
  if (queuedMessages(key).length === 0) return;
  useChatQueueStore.setState((s) => (s.held[key] === why ? s : { held: { ...s.held, [key]: why } }));
}

export function releaseChatQueue(key: string): void {
  useChatQueueStore.setState((s) => (key in s.held ? { held: omit(s.held, key) } : s));
}

/** Forgets `key`'s queue entirely — its conversation was deleted. Returns what was in it, for a
 *  caller that has files to clean up. */
export function dropChatQueue(key: string): QueuedChatMessage[] {
  const dropped = queuedMessages(key);
  useChatQueueStore.setState((s) =>
    key in s.items || key in s.held ? { items: omit(s.items, key), held: omit(s.held, key) } : s,
  );
  return dropped;
}

/** The files `key`'s queued messages are carrying — which a re-read of the staged list must not
 *  put back on the composer, or they would be sent twice. */
export function queuedAttachmentIds(key: string): Set<string> {
  return new Set(queuedMessages(key).flatMap((item) => (item.attachments ?? []).map((file) => file.id)));
}

/** `key`'s queue, for a component. `null` — no conversation yet — reads as empty. */
export function useChatQueue(key: string | null): QueuedChatMessage[] {
  return useChatQueueStore((s) => (key ? (s.items[key] ?? EMPTY_QUEUE) : EMPTY_QUEUE));
}

export function useChatQueueHold(key: string | null): QueueHold | null {
  return useChatQueueStore((s) => (key ? (s.held[key] ?? null) : null));
}

// --- Mid-turn messages (`steer.rs`) -----------------------------------------------------------
//
// A message queued while a turn runs is also *offered* to that turn. An engine that can read a
// message mid-turn (Claude, Antigravity) takes it at its next step, and it leaves the queue for the
// question bubble («añadido mientras respondía»); one that cannot refuses the offer, and nothing
// changes — the message goes out as the next turn, as it always did. The queue's order holds: only
// its head is offered, then the next once the head was accepted, and a message that is not plain
// text (a command, files, a skill) stops the offers there, since what follows it was written after it.

/** What a running turn can be handed: a message, with its files and its skill — not a command,
 *  which acts on the conversation itself (`/compact`, `/clear`) and must wait for the turn to end. */
export function canSteer(item: QueuedChatMessage): boolean {
  return !item.command;
}

/** Where a surface's messages keep their files, for the backend to resolve their ids. */
export interface SteerFiles {
  filesIn: "repo" | "chat";
  conversationId: string;
}

function patchItem(key: string, id: string, patch: Partial<QueuedChatMessage>): void {
  useChatQueueStore.setState((s) => {
    const list = s.items[key];
    if (!list?.some((item) => item.id === id)) return s;
    return { items: { ...s.items, [key]: list.map((item) => (item.id === id ? { ...item, ...patch } : item)) } };
  });
}

const offering = new Set<string>();
const offerAgain = new Set<string>();

const filesOf = new Map<string, SteerFiles>();

/** Offers `key`'s queue, in order, to the turn `runId` is running — see the section above. `files`
 *  says where its messages' attachments are; remembered for the offers the mailbox events make. */
export async function offerQueueToTurn(key: string, runId: string, files?: SteerFiles): Promise<void> {
  if (files) filesOf.set(key, files);
  if (offering.has(key)) {
    offerAgain.add(key);
    return;
  }
  offering.add(key);
  try {
    for (;;) {
      if (queueHold(key)) return;
      const next = queuedMessages(key).find((item) => item.steeredTo !== runId);
      if (!next || !canSteer(next)) return;
      const where = filesOf.get(key);
      const attached = (next.attachments ?? []).map((file) => file.id);
      // Files with nowhere to look them up stay for the next turn, which knows its conversation.
      if (attached.length > 0 && !where) return;
      const accepted = await Promise.resolve(
        chatSteer(runId, next.id, next.text, {
          files: attached,
          filesIn: where?.filesIn,
          // The backend files the message under its conversation before the engine is handed it.
          conversationId: where?.conversationId ?? conversationOfKey(key),
          skill: next.skill ?? null,
        }),
      ).catch(() => false);
      if (!accepted) return;
      patchItem(key, next.id, { steeredTo: runId });
    }
  } finally {
    offering.delete(key);
    if (offerAgain.delete(key)) void offerQueueToTurn(key, runId);
  }
}

/** The run stopped listening: what it never read goes back to waiting for the next turn. */
function forgetOffers(key: string, runId: string): void {
  useChatQueueStore.setState((s) => {
    const list = s.items[key];
    if (!list?.some((item) => item.steeredTo === runId)) return s;
    return { items: { ...s.items, [key]: list.map((item) => (item.steeredTo === runId ? { ...item, steeredTo: undefined } : item)) } };
  });
}

/**
 * A turn's reply landed: the messages it read leave the queue (the event may have been missed),
 * and the ones it did not are plain queued messages again — the next turn takes them. Returns the
 * read ones that were still queued, for the surface to add to the question. Before the queue
 * advances, or a message the model already read would be sent again.
 */
export function settleSteers(key: string, runId: string | null, steered: readonly { id: string; text: string }[] | undefined): string[] {
  const ids = new Set((steered ?? []).map((steer) => steer.id));
  const list = queuedMessages(key);
  const late = (steered ?? []).filter((steer) => list.some((item) => item.id === steer.id)).map((steer) => steer.text);
  if (ids.size > 0) {
    const rest = list.filter((item) => !ids.has(item.id));
    useChatQueueStore.setState((s) => ({ items: rest.length > 0 ? { ...s.items, [key]: rest } : omit(s.items, key) }));
  }
  if (runId) forgetOffers(key, runId);
  return late;
}

/**
 * Before a queued message is removed or taken back to edit: one offered to a running turn is
 * taken back from it too. Resolves `false` when it had already reached the model — it will read
 * it, and the transcript will show it.
 */
export async function retractQueued(item: QueuedChatMessage | null): Promise<boolean> {
  if (!item?.steeredTo) return true;
  return Promise.resolve(chatUnsteer(item.steeredTo, item.id)).catch(() => true);
}

/** A chat surface the mailbox events are routed to. */
export interface SteerSurface {
  /** The queue of the conversation `runId` is a turn of, when it is one of this surface's. */
  keyOfRun: (runId: string) => string | null;
  /** The model read `text` in the turn `runId` is running: add it to that turn's question. */
  onAbsorbed: (runId: string, text: string) => void;
  /** Where the conversation of `runId` keeps its files. */
  filesOfRun?: (runId: string) => SteerFiles | undefined;
}

const surfaces: SteerSurface[] = [];
let steerListener: Promise<unknown> | null = null;

export function registerSteerSurface(surface: SteerSurface): void {
  surfaces.push(surface);
}

/** Starts listening for `ai:steer` — once, lazily, from the first send (a test DOM has no bridge). */
export function ensureSteerListener(): void {
  if (steerListener) return;
  steerListener = Promise.resolve()
    .then(() =>
      onAiSteer((event) => {
        for (const surface of surfaces) {
          const key = surface.keyOfRun(event.run_id);
          if (!key) continue;
          if (event.status === "open") {
            void offerQueueToTurn(key, event.run_id, surface.filesOfRun?.(event.run_id));
          } else if (event.status === "absorbed" && event.id) {
            const list = queuedMessages(key);
            const rest = list.filter((item) => item.id !== event.id);
            if (rest.length !== list.length) {
              useChatQueueStore.setState((s) => ({ items: rest.length > 0 ? { ...s.items, [key]: rest } : omit(s.items, key) }));
            }
            if (event.text) surface.onAbsorbed(event.run_id, event.text);
          } else if (event.status === "closed") {
            forgetOffers(key, event.run_id);
            for (const id of event.uncertain ?? []) patchItem(key, id, { delivery: "uncertain" });
          }
        }
      }),
    )
    .catch(() => {
      steerListener = null;
    });
}

// --- Persistence ------------------------------------------------------------------------------

const QUEUES_KEY = "chat_queues";
/** Caps against a runaway, not a working limit: a queue is a handful of messages. Past them the
 *  oldest conversations' queues go first. */
export const MAX_QUEUED_PER_CHAT = 200;
export const MAX_QUEUED_CHATS = 200;
/** Every chat's queue persists — a message written and not yet sent is the user's work. */
const PERSISTED_PREFIXES = ["panel:", "chat:"];
const isPersistedKey = (key: string) => PERSISTED_PREFIXES.some((prefix) => key.startsWith(prefix));

let queuesLoad: Promise<void> | null = null;
let queuesTimer: ReturnType<typeof setTimeout> | null = null;
let applyingLoad = false;
/** Keys that came off disk and have not had their attachments checked against the staged files. */
const unvalidated = new Set<string>();
/** Queues this window changed since its last write: only those are written over what the disk
 *  holds, so a window never clobbers another window's queue for a conversation it did not touch. */
const dirty = new Set<string>();

function isQueued(value: unknown): value is QueuedChatMessage {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && typeof item.text === "string" && typeof item.queuedAt === "number";
}

function isAttachment(value: unknown): value is ChatAttachment {
  if (!value || typeof value !== "object") return false;
  const file = value as Record<string, unknown>;
  return typeof file.id === "string" && typeof file.name === "string";
}

/** What goes to disk: the panel chats' queues, newest conversations kept, each capped. */
export function serializeChatQueues(items: Record<string, QueuedChatMessage[]>): string {
  const entries = Object.entries(items)
    .filter(([key, list]) => isPersistedKey(key) && list.length > 0)
    .sort((a, b) => (a[1][a[1].length - 1]?.queuedAt ?? 0) - (b[1][b[1].length - 1]?.queuedAt ?? 0))
    .slice(-MAX_QUEUED_CHATS)
    .map(([key, list]) => [key, list.slice(0, MAX_QUEUED_PER_CHAT).map(({ steeredTo: _run, ...item }) => item)] as const);
  return JSON.stringify(Object.fromEntries(entries));
}

function parseChatQueues(raw: string | null): Record<string, QueuedChatMessage[]> {
  const out: Record<string, QueuedChatMessage[]> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") return out;
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isPersistedKey(key) || !Array.isArray(list)) continue;
      const kept = list
        .filter(isQueued)
        .slice(0, MAX_QUEUED_PER_CHAT)
        .map(({ steeredTo: _run, ...item }) => ({
          ...item,
          delivery: item.delivery === "uncertain" ? ("uncertain" as const) : undefined,
          attachments: Array.isArray(item.attachments) ? item.attachments.filter(isAttachment) : undefined,
        }));
      if (kept.length > 0) out[key] = kept;
    }
  } catch {
    // A corrupt blob is a lost queue, never a broken chat.
  }
  return out;
}

/**
 * Reads the persisted queues once and puts them under whatever was queued this session. Everything
 * that comes back is held as `"restored"`: it does not send until the user says so.
 */
export function loadChatQueues(): Promise<void> {
  if (!queuesLoad) {
    queuesLoad = (async () => {
      const raw = await Promise.resolve(getSetting(QUEUES_KEY)).catch(() => null);
      const stored = parseChatQueues(raw ?? null);
      applyingLoad = true;
      try {
        useChatQueueStore.setState((s) => {
          const items = { ...s.items };
          const held = { ...s.held };
          for (const [key, list] of Object.entries(stored)) {
            // This session's queue for the key is newer than the disk copy.
            if (items[key]?.length) continue;
            items[key] = list;
            held[key] = "restored";
            unvalidated.add(key);
          }
          return { items, held };
        });
      } finally {
        applyingLoad = false;
      }
    })();
  }
  return queuesLoad;
}

/**
 * Drops, from a restored queue, the attachments whose staged copy is gone. `staged` is the
 * conversation's staged list, or `null` when it could not be read — in which case nothing is
 * dropped, since "could not ask" is not "they are gone".
 */
export async function restoreChatQueue(key: string, staged: ChatAttachment[] | null): Promise<void> {
  await loadChatQueues();
  if (!unvalidated.delete(key) || staged === null) return;
  const live = new Map(staged.map((file) => [file.id, file]));
  useChatQueueStore.setState((s) => {
    const list = s.items[key];
    if (!list) return s;
    return {
      items: {
        ...s.items,
        [key]: list.map((item) =>
          item.attachments
            ? {
                ...item,
                attachments: item.attachments.filter((file) => live.has(file.id)).map((file) => live.get(file.id) ?? file),
              }
            : item,
        ),
      },
    };
  });
}

function persistChatQueues(now: boolean): void {
  if (queuesTimer && !now) return;
  if (queuesTimer) clearTimeout(queuesTimer);
  queuesTimer = setTimeout(
    () => {
      queuesTimer = null;
      void (async () => {
        // After the read, so a write can never clobber what the disk still holds.
        await loadChatQueues();
        const mine = [...dirty];
        dirty.clear();
        try {
          // Read again right before writing: another window may have queued since this one loaded.
          const onDisk = parseChatQueues((await Promise.resolve(getSetting(QUEUES_KEY)).catch(() => null)) ?? null);
          const items = useChatQueueStore.getState().items;
          for (const key of mine) {
            if (items[key]?.length) onDisk[key] = items[key];
            else delete onDisk[key];
          }
          await setSetting(QUEUES_KEY, serializeChatQueues(onDisk));
        } catch {
          // Not written: keep them marked so the next change tries again.
          for (const key of mine) dirty.add(key);
        }
      })();
    },
    now ? 0 : 400,
  );
}

useChatQueueStore.subscribe((state, prev) => {
  if (applyingLoad || state.items === prev.items) return;
  let added = false;
  for (const key of new Set([...Object.keys(state.items), ...Object.keys(prev.items)])) {
    if (state.items[key] === prev.items[key]) continue;
    dirty.add(key);
    if ((state.items[key]?.length ?? 0) > (prev.items[key]?.length ?? 0)) added = true;
  }
  // A new message is on disk at once; the other changes (a removal, a hold) can wait a moment.
  persistChatQueues(added);
});
