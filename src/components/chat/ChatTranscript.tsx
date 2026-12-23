import { SYSTEM_ACCOUNT } from "../../lib/aiAccounts";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flattenSteers } from "../../lib/chatSteer";
import { ArrowDown, ArrowUpRight, ChevronDown, Eraser, Forward, MessageSquarePlus, MessageSquareShare, Quote, UsersRound } from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import { LiveTurn } from "./LiveTurn";
import { laterMessages } from "../../lib/followUps";
import {
  ChatMessageBubble,
  dayDivider,
  type ChatBubbleActions,
  type ChatBubbleMessage,
} from "./ChatMessageBubble";
import { SelectionActions } from "./SelectionActions";
import { ChatFindBar, useChatFind } from "./ChatFind";
import { useTextMenu } from "../common/TextMenu";
import { CompactionMark } from "./CompactionMark";
import { COLUMN_GUTTER, READING_COLUMN, useLocale } from "./chatChrome";
import { providerCapabilities } from "../../lib/aiProviders";
import { diagnoseRun, serviceOnPort } from "../../lib/runDiagnosis";
import { useAiRunStore } from "../../state/aiRunStore";
import { useT } from "../../state/languageStore";
import type { ChatContinuation, ChatOutput, ContextReset } from "../../lib/tauri/chatCommands";
import { modelRouteLabel } from "../ai/ModelTag";
import { useAccountName } from "../../state/aiAccountsStore";
import { EMPTY_CONVERSATION, useConversationStore } from "../../state/conversationStore";
import type { ConversationMessage } from "../../state/conversationStore";

/**
 * How far from the bottom still counts as "at the bottom".
 *
 * Not zero, and the margin is load-bearing. Sub-pixel layout, a scrollbar that appears mid-turn and
 * an image finishing its decode all leave `scrollHeight - scrollTop - clientHeight` at two or three
 * pixels when the view is visually pinned to the tail, and a strict comparison would read every one
 * of those as "the user scrolled up" and stop following. Forty pixels is under one line of body
 * text, so nothing a person could deliberately scroll to falls inside it.
 */
const STICK_THRESHOLD = 40;

/**
 * The transcript.
 *
 * # The auto-scroll, which is the whole component
 *
 * Getting this wrong is the single most irritating bug a chat UI can have, and it has exactly two
 * failure modes, both of which come from the same mistake: treating "follow the tail" as a property
 * of the *messages* rather than of the *reader*.
 *
 * - Always scrolling means a user reading back through a long answer is yanked to the bottom every
 *   time another hundred tokens land. There is no recovery: scroll up, lose it, scroll up, lose it.
 * - Never scrolling means the reply writes itself off-screen and the user has to chase it down.
 *
 * So the state here is one boolean — *is the reader at the bottom* — and it is derived from where
 * the container actually is, on every scroll event, rather than from which gesture caused it. That
 * choice is what makes this robust: a programmatic `scrollTo` fires `scroll` just like a wheel does,
 * and code that tried to tell them apart (a flag set around the call, a timestamp, a wheel listener)
 * has to be right about event ordering in every browser and is wrong the first time a scroll is
 * interrupted. Measuring the position instead cannot disagree with itself — after a scroll to the
 * bottom the distance is zero, so the boolean stays true without anyone having to remember to
 * restore it.
 *
 * The pill is the other half. Stopping the auto-scroll without offering a way back would trade an
 * irritating bug for a stranding one, and it carries the *reason* it appeared — there is new
 * content down there — rather than being a permanent "scroll down" affordance.
 */
export function ChatTranscript({
  onEditRequest,
  onQuoteReply,
  onQuoteNewChat,
  onTransform,
  onDraft,
}: {
  /** Puts a past user turn back in the composer for editing. Lives in `ChatView` because the
   *  composer is a sibling, not a child — the transcript knows which turn, not where the caret is. */
  onEditRequest: (turn: number, content: string) => void;
  /** Quotes a selected passage into this conversation's composer. Same division of labour as
   *  `onEditRequest`: the transcript knows what was selected, `ChatView` owns the draft. */
  onQuoteReply: (passage: string) => void;
  /** Carries a selected passage into a conversation that does not exist yet. */
  onQuoteNewChat: (passage: string) => void;
  /** Quotes a passage with an instruction about it, for the composer. */
  onTransform?: (kind: "explain" | "improve" | "shorten", passage: string) => void;
  /** Leaves a message written in the composer, unsent. */
  onDraft?: (text: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activeId = useConversationStore((s) => s.activeId);
  const session = useConversationStore(
    (s) => (s.activeId ? s.byConversation[s.activeId] : undefined) ?? EMPTY_CONVERSATION,
  );
  const streamingText = useConversationStore((s) => s.streamingText);
  const streamingThinking = useConversationStore((s) => s.streamingThinking);
  const skipReveal = useConversationStore((s) => s.skipReveal);
  /** The live log of the turn in flight, read for a failure the run is stuck in rather than for
   *  display — `AiRunLog` already draws the lines themselves. */
  const liveLines = useAiRunStore((s) => (session.runId ? s.linesByRun[session.runId] : undefined));
  const diagnosis = useMemo(() => diagnoseRun(liveLines), [liveLines]);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Right-click on a selected passage: Copy, and the two things the floating bar offers for it. */
  const textMenu = useTextMenu((passage) => [
    { label: t("chat.quoteReply"), icon: Quote, separated: true, onClick: () => onQuoteReply(passage) },
    { label: t("chat.quoteNewChat"), icon: MessageSquarePlus, onClick: () => onQuoteNewChat(passage) },
  ]);
  /** The scroller's single child, whose height IS the transcript's height — observed rather than
   *  derived, so a reveal that grows the text without changing any state still moves the view. */
  const contentRef = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the tail. A ref rather than state: it is read inside layout effects
   *  on every chunk, and a re-render per token to store a boolean nobody renders is wasted work. */
  const stick = useRef(true);
  /** The pill's visibility, which *is* rendered — so it is state, and it only flips when the
   *  reader crosses the threshold rather than on every scroll event. */
  const [detached, setDetached] = useState(false);
  /** How many messages the reader had been shown when they last were at the tail, so the pill can say
   *  how many arrived while they were reading further up. */
  const seenCount = useRef(0);
  /**
   * Where this conversation was compacted, if it was.
   *
   * Two primitive selectors rather than one returning the conversation row: a selector that built
   * an object would hand back a new reference on every store change and re-render the transcript
   * on every keystroke anywhere in the app.
   */
  const compactedThrough = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.compactedThroughTurn ?? null,
  );
  const compactedSummary = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.compactedSummary ?? "",
  );
  const uncompact = useConversationStore((s) => s.uncompact);
  /** Where this conversation arrived from the assistant panel, if it did — primitives again, for the
   *  reason given above. */
  const movedThrough = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.movedThroughTurn ?? null,
  );
  const movedAt = useConversationStore((s) => s.conversations.find((c) => c.id === s.activeId)?.movedAt ?? null);
  const movedRepo = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.projectName ?? "",
  );
  /** Where its context started again in the assistant — the row's own array, so the reference holds
   *  until the row changes. */
  const contextResets = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.contextResets ?? NO_RESETS,
  );
  /** What this thread continues, if it was started from another — the row's own object, so the
   *  reference holds until the row changes — and whether that thread is still here to go back to. */
  const continuedFrom = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.continuedFrom ?? null,
  );
  const originListed = useConversationStore((s) => {
    const from = s.conversations.find((c) => c.id === s.activeId)?.continuedFrom;
    return !!from && s.conversations.some((c) => c.id === from.conversationId);
  });
  /** The ones whose turn has not been asked yet: a `/clear` still waiting, drawn at the end. */
  const lastTurn = session.messages[session.messages.length - 1]?.turn ?? -1;
  const waitingResets = useMemo(() => contextResets.filter((reset) => reset.turn > lastTurn), [contextResets, lastTurn]);

  const atBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD;
  }, []);

  const jump = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = true;
    setDetached(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const onScroll = useCallback(() => {
    const bottom = atBottom();
    stick.current = bottom;
    setDetached((was) => (was === !bottom ? was : !bottom));
  }, [atBottom]);

  const pendingId = session.pendingMessageId;
  const pendingText = pendingId ? (streamingText[pendingId] ?? "") : "";
  /** How many of the running turn's messages it answered on their own. */
  const liveLater = session.sending ? laterMessages(pendingText) : 0;
  const pendingThinking = pendingId ? (streamingThinking[pendingId] ?? "") : "";
  const count = session.messages.length;

  // Follow the tail — but only if the reader is still on it. `useLayoutEffect` and not `useEffect`
  // so the correction happens in the same frame the new content is painted in; with the async one
  // the transcript visibly jumps after the token appears, once per token.
  useLayoutEffect(() => {
    if (stick.current) {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      seenCount.current = count;
    }
  }, [count, pendingText, pendingThinking, session.sending]);

  /**
   * The same rule, driven by the content's own height instead of by a dependency list.
   *
   * The effect above cannot see the case that matters most. Five of the six providers cannot type,
   * so their answers arrive whole and are uncovered by the typewriter in `conversationStore` — and
   * during that reveal *none* of those four dependencies change: the message is already in
   * `session.messages` so `count` is fixed, `pendingMessageId` is null so `pendingText` stays the
   * empty string, and `sending` is already false. The answer grew by six paragraphs and nothing
   * asked the transcript to follow it.
   *
   * It was worse than a missed scroll. `detached` is only ever set from `onScroll`, and nothing
   * scrolled — so `stick` stayed true, the pill never appeared, and the reader was left with no
   * way back to an answer being written off the bottom of the screen.
   *
   * A `ResizeObserver` on the content is the honest signal, because the question is not "did state
   * change" but "did this get taller". That also picks up the window being resized mid-answer and an
   * image finishing loading after its markdown rendered.
   *
   * The scroller is observed as well, for the cases that change the *window* onto the transcript
   * rather than the transcript: the composer growing as the user types, the queue strip appearing
   * above it — each shrinks the scroller from below, and the newest lines went under them — and the
   * view coming back from another app, where a hidden scroller could not follow what landed.
   */
  useLayoutEffect(() => {
    const content = contentRef.current;
    const el = scrollRef.current;
    if (!content || !el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A different conversation is a different document: re-attach to the tail and land there without
  // an animation, because animating a jump the reader did not ask for is how a switch comes to feel
  // like a scroll they have to undo.
  useEffect(() => {
    stick.current = true;
    setDetached(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeId]);

  const streamsTokens = providerCapabilities(session.provider).streamsTokens;

  const onSkipReveal = useCallback(() => skipReveal(activeId ?? ""), [skipReveal, activeId]);

  // ⌘F: the same find bar the assistant's chats have, over this transcript.
  const findRootRef = useRef<HTMLDivElement>(null);
  const find = useChatFind({ rootRef: findRootRef, contentRef, scrollRef, conversationId: activeId ?? undefined });

  if (!activeId) return null;

  return (
    <div ref={findRootRef} className="relative min-h-0 flex-1">
      {find.open && (
        <div className="absolute inset-x-0 top-0 z-10 bg-[var(--cf-surface)]">
          <ChatFindBar find={find} />
        </div>
      )}
      {/* `cf-paper-scroll`: at the «completa» motion level, what scrolls rolls under the edges like
          paper round a roller — a ~5px band at each edge (index.css). */}
      <div ref={scrollRef} onScroll={onScroll} onContextMenu={textMenu.onText} className="cf-paper-scroll h-full overflow-y-auto">
        {/* `wrap-anywhere` for everything in the column — thinking, queued turns, error banners, the
            continued-from legend — not only the bubbles: any of them can carry a path with no space. */}
        <div ref={contentRef} className={`${READING_COLUMN} ${COLUMN_GUTTER} space-y-5 py-8 wrap-anywhere`}>
          {/* `session.loaded` and not just an empty array: a conversation whose transcript is
              still in flight also has no messages, and telling the reader "nothing asked yet" for
              two frames about a chat they can see in the sidebar is worse than showing nothing. */}
          {/* Where a thread started from another came from, and the summary it carries — above
              everything, since everything here comes after it. Open while nothing has been asked:
              then it is the whole of what this thread knows. */}
          {continuedFrom && (
            <ContinuedMark key={activeId} from={continuedFrom} linked={originListed} startOpen={count === 0} />
          )}

          {count === 0 && session.loaded && !session.sending && !continuedFrom && (
            <div className="flex flex-col items-center gap-3 pt-16 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]">
                <AiSparkles size={20} />
              </div>
              <p className="text-[14px] font-semibold">{t("chat.emptyTurnTitle")}</p>
              <p className="max-w-[360px] text-[13px] leading-relaxed text-[var(--cf-text-muted)]">
                {t("chat.emptyTurnSubtitle")}
              </p>
            </div>
          )}

          {session.messages.map((message, index) => (
            <Fragment key={message.id}>
              {/* Above the turn the assistant started over at — drawn before its question. */}
              {session.messages[index - 1]?.turn !== message.turn &&
                contextResets
                  .filter((reset) => reset.turn === message.turn)
                  .map((reset) => <ContextMark key={`${reset.reason}-${reset.turn}`} reset={reset} />)}
              <TranscriptTurn
                message={message}
                previous={session.messages[index - 1]}
                locale={locale}
                conversationId={activeId}
                // Every action on a turn is disabled while another one is running, for the reason
                // `chat_send` enforces on its own side: a conversation holds one lease and can only
                // resume its engine session once at a time. A turn still being uncovered by the
                // typewriter is excluded for a softer reason: its text on screen is not yet the text
                // that would be replayed, so a cost chip counting it would be counting a lie.
                canAct={!session.sending && session.revealingMessageId === null}
                revealing={message.id === session.revealingMessageId}
                onSkipReveal={onSkipReveal}
                onEditRequest={onEditRequest}
                latest={index === session.messages.length - 1}
                question={message.role === "assistant" ? session.messages[index - 1]?.content : undefined}
                answeredLater={message.role === "user" ? (index === session.messages.length - 1 ? liveLater : laterMessages(session.messages[index + 1]?.content)) : 0}
                onDraft={onDraft}
              />
              {/* The line the engine's memory starts at. Drawn between the turns it covers and the
                  ones sent verbatim, which is the only place it means anything — a band at the top
                  of the transcript would say "this was compacted" without saying *how far*. */}
              {compactedThrough !== null &&
                message.turn === compactedThrough &&
                session.messages[index + 1]?.turn !== compactedThrough && (
                  <CompactionMark
                    turns={compactedThrough + 1}
                    summary={compactedSummary}
                    onUndo={() => void uncompact(activeId)}
                  />
                )}
              {/* Where it arrived from the assistant: what is above was asked there, what is below
                  here. The same rule for placing it as the compaction line's. */}
              {movedThrough !== null &&
                message.turn === movedThrough &&
                session.messages[index + 1]?.turn !== movedThrough && (
                  <MovedMark repo={movedRepo} at={movedAt} locale={locale} />
                )}
            </Fragment>
          ))}

          {waitingResets.map((reset) => (
            <ContextMark key={`${reset.reason}-${reset.turn}`} reset={reset} />
          ))}

          {session.sending && (
            <div className="space-y-2">
              {/*
                The turn in flight, as one card for *every* provider: the thinking mark in the
                gutter, the phase it is in, the reasoning and the steps — and, as it streams, the
                answer itself in the same column, beside the mark that is writing it.

                For Claude the reasoning and the answer stream token by token. For the other five
                nothing arrives until the turn lands — their headless modes emit structured steps
                and no intra-message text — so the steps are the entire answer to "is it alive".

                Its Stop is the one thing this view does not want. The composer's send button has
                already become Stop while a turn runs, and it sits where the hand already is — two
                buttons for one action, one above the transcript and one below it, read as two
                different actions.
              */}
              <LiveTurn
                variant="reading"
                runId={session.runId ?? undefined}
                startedAt={session.runStartedAt}
                text={pendingText}
                thinking={pendingThinking}
                question={session.messages[session.messages.length - 1]?.content}
                onRetry={activeId ? () => useConversationStore.getState().retryTurn(activeId) : undefined}
                onDraft={onDraft}
                provider={session.provider ?? undefined}
              />
              {/* What the log is actually saying, while it is still saying it.
                  A CLI pointed at an endpoint that is not listening retries rather than fails, so
                  without this the run spins until the user gives up and presses Stop — with the
                  explanation on screen the whole time, in a wall of identical orange lines nobody
                  should have to read. See `lib/runDiagnosis`. */}
              {diagnosis && (
                <p className="pl-11 text-[11px] leading-relaxed text-[var(--cf-warning)]">
                  {serviceOnPort(diagnosis.url)
                    ? t("chat.endpointUnreachableKnown", {
                        url: diagnosis.url,
                        service: serviceOnPort(diagnosis.url) ?? "",
                      })
                    : t("chat.endpointUnreachable", { url: diagnosis.url })}
                </p>
              )}
              {!streamsTokens && !pendingText && !diagnosis && (
                <p className="pl-11 text-[10.5px] text-[var(--cf-text-muted)]">
                  {t("chat.noStreamingNotice")}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Scoped to the scroller, so a selection in the sidebar or the composer is somebody else's.
          It portals to the body and positions itself from the viewport, which is why it can be a
          sibling here rather than inside the clipping scroll box. */}
      <SelectionActions scope={scrollRef} onQuoteReply={onQuoteReply} onQuoteNewChat={onQuoteNewChat} onTransform={onTransform} />
      {textMenu.menu}

      <TurnRail
        marks={session.messages.filter((m) => m.role === "user").map((m) => ({ id: m.id, label: m.content }))}
        onPick={(id) => {
          const el = scrollRef.current?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(id)}"]`);
          if (!el) return;
          stick.current = false;
          el.scrollIntoView({ block: "start", behavior: "smooth" });
        }}
      />

      {detached && (
        <button
          type="button"
          onClick={() => jump()}
          className="cf-fade-in absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-3 py-1.5 text-[12px] text-[var(--cf-text)] shadow-[var(--cf-shadow)]"
        >
          <ArrowDown size={12} />
          {count > seenCount.current ? t("chat.jumpToLatestN", { n: count - seenCount.current }) : t("chat.jumpToLatest")}
        </button>
      )}
    </div>
  );
}

/**
 * One tick per question on the right edge, for a long conversation: pressing one scrolls to it. Only
 * from five questions on — in a short chat the scrollbar already says everything — and capped, since a
 * hundred ticks are a texture, not a map.
 */
function TurnRail({ marks, onPick }: { marks: { id: string; label: string }[]; onPick: (id: string) => void }) {
  if (marks.length < 5) return null;
  const shown = marks.length > 40 ? marks.filter((_, i) => i % Math.ceil(marks.length / 40) === 0) : marks;
  return (
    <div className="pointer-events-none absolute right-1 top-1/2 hidden max-h-[60%] -translate-y-1/2 flex-col justify-center gap-1.5 overflow-hidden fit-md:flex">
      {shown.map((mark) => (
        <button
          key={mark.id}
          type="button"
          title={mark.label.slice(0, 80)}
          aria-label={mark.label.slice(0, 80)}
          onClick={() => onPick(mark.id)}
          className="pointer-events-auto h-0.5 w-3 rounded-full bg-[var(--cf-border-strong,var(--cf-border))] transition-all hover:w-5 hover:bg-[var(--cf-accent)]"
        />
      ))}
    </div>
  );
}

/**
 * One turn plus, when the day changes, the divider announcing it.
 *
 * Memoised on primitives and on the message object's own identity, which together are what make the
 * memo on `ChatMessageBubble` mean anything. The bubble compares its props by reference, so a
 * parent that rebuilt `{ role, content, … }` and `{ onRegenerate, … }` inline on every render would
 * hand it two fresh objects per commit and re-render every turn in the transcript on every token of
 * the one in flight — the memo would still be there, still doing nothing, and the profile would
 * look exactly like no memo at all. Converting the row and binding the callbacks *here*, behind a
 * memo of its own, is what keeps both stable: the store never mutates a stored message, so
 * `message` is a stable key, and the store's own actions are stable by construction.
 */
const TranscriptTurn = memo(function TranscriptTurn({
  message,
  previous,
  locale,
  conversationId,
  canAct,
  revealing,
  onSkipReveal,
  onEditRequest,
  latest,
  question,
  answeredLater,
  onDraft,
}: {
  message: ConversationMessage;
  previous: ConversationMessage | undefined;
  locale: string;
  conversationId: string;
  canAct: boolean;
  /** This turn is the one the typewriter is currently uncovering. */
  revealing: boolean;
  onSkipReveal: () => void;
  onEditRequest: (turn: number, content: string) => void;
  /** The last turn of the transcript: the only one whose questions can still be answered. */
  latest: boolean;
  /** See `ChatMessageBubble`: an answer's question, and how many of a question's messages were
   *  answered further down. */
  question?: string;
  answeredLater: number;
  onDraft?: (text: string) => void;
}) {
  const t = useT();
  const regenerate = useConversationStore((s) => s.regenerate);
  const branch = useConversationStore((s) => s.branch);
  const setEngine = useConversationStore((s) => s.setEngine);
  const sessionProvider = useConversationStore((s) => s.byConversation[conversationId]?.provider ?? null);
  const sessionModel = useConversationStore((s) => s.byConversation[conversationId]?.model ?? "");
  const sessionAccount = useConversationStore((s) => s.byConversation[conversationId]?.accountId ?? null);
  /**
   * The files this turn wrote, resolved against what the directory holds now.
   *
   * Two sources, deliberately. The message says *which paths were this turn's* — nothing else can,
   * since the directory is a flat set of files with no memory of who wrote what. The listing says
   * what still exists and how big it is, so a file the user has since deleted quietly loses its chip
   * instead of keeping one that fails when pressed.
   */
  const listing = useConversationStore((s) => s.outputs[conversationId]);
  const produced = useMemo(() => {
    const paths = message.outputs;
    if (!paths || !listing) return undefined;
    const files = paths
      .map((path) => listing.find((file) => file.path === path))
      .filter((file): file is ChatOutput => file !== undefined);
    return files.length > 0 ? { conversationId, files } : undefined;
  }, [message.outputs, listing, conversationId]);

  const bubble = useMemo<ChatBubbleMessage>(
    () => ({
      role: message.role,
      content: message.content,
      createdAt: message.createdAt,
      provider: message.provider ?? undefined,
      model: message.model ?? undefined,
      engineVersion: message.engineVersion ?? undefined,
      responseTimeMs: message.responseTimeMs ?? undefined,
      trace: message.trace ?? undefined,
      // Folded with the trace into the turn's "Thought for…" line, above the answer.
      thinking: message.thinking ?? undefined,
      isError: message.isError,
      isCancelled: message.isCancelled,
      engineCompaction: message.engineCompaction,
    }),
    [message],
  );

  // The engine's resume token for this thread, for the mark beside each answer to copy.
  const engineSessionId = useConversationStore(
    (s) => s.conversations.find((c) => c.id === conversationId)?.engineSessionId ?? null,
  );

  const actions = useMemo<ChatBubbleActions>(
    () => ({
      onRegenerate: canAct && message.role === "assistant" ? () => regenerate(message.turn) : undefined,
      onEdit: canAct && message.role === "user" ? () => onEditRequest(message.turn, flattenSteers(message.content)) : undefined,
      onBranch: canAct ? () => void branch(conversationId, message.turn) : undefined,
      // Every one of these replays the prefix up to and including this turn — see `CostChip`.
      replayTurns: message.turn,
      // Only on a failed turn, and only when the failure named a model: this is the "model not
      // found" remedy, and the ids come from the CLI's own "did you mean". The provider is the
      // conversation's, not the message's — a turn that failed before the engine reported anything
      // has no provider on it, and the thread's is the one being repaired.
      onPickModel:
        message.isError && sessionProvider
          ? (model: string) => void setEngine(conversationId, sessionProvider, model)
          : undefined,
      // The thread's own account: the login that expired is the one this conversation runs as.
      signIn:
        message.isError && sessionProvider
          ? {
              provider: sessionProvider,
              accountId: sessionAccount,
              onUseAccount: canAct
                ? (account: string | null) =>
                    void setEngine(conversationId, sessionProvider, sessionModel, account ?? SYSTEM_ACCOUNT).then(() =>
                      regenerate(message.turn),
                    )
                : undefined,
            }
          : undefined,
      onAnswer:
        canAct && latest && message.role === "assistant"
          ? (text: string) => useConversationStore.getState().submit(conversationId, text)
          : undefined,
      onDraft: latest ? onDraft : undefined,
    }),
    [onDraft, canAct, latest, message, conversationId, regenerate, branch, onEditRequest, setEngine, sessionProvider, sessionModel, sessionAccount],
  );

  const day = useMemo(() => dayDivider(bubble, previous && { role: previous.role, content: "", createdAt: previous.createdAt }, locale), [bubble, previous, locale]);

  return (
    <Fragment>
      {day && (
        <div className="flex items-center gap-2 pt-1">
          <div className="h-px flex-1 bg-[var(--cf-border)]" />
          <span className="text-[10.5px] text-[var(--cf-text-muted)]">{day}</span>
          <div className="h-px flex-1 bg-[var(--cf-border)]" />
        </div>
      )}
      {/* `group` here and not on the bubble: the hover row lives inside the bubble component but
          must reveal on hover of the whole turn, divider excluded. */}
      {/* A settled turn far off screen is neither laid out nor painted (`content-visibility`), which
          is most of a long transcript — the assistant's panel does the same (`PanelChat`). The
          newest turn and one still being uncovered are left alone, so streaming and the
          follow-the-bottom logic measure real sizes; `auto` remembers the last size drawn. The box
          reaches a little past its text on either side so what a bubble draws in that margin (an
          error's rule) is inside the containment rather than cut by it. */}
      <div
        className="group -mx-2 px-2"
        data-turn-id={message.role === "user" ? message.id : undefined}
        style={!latest && !revealing ? { contentVisibility: "auto", containIntrinsicSize: "auto 120px" } : undefined}
      >
        <ChatMessageBubble message={bubble} variant="reading" actions={actions} outputs={produced} sessionId={engineSessionId} question={question} answeredLater={answeredLater} />
        {revealing && (
          // The typewriter is a courtesy, not a rule. An answer that is already whole on disk and
          // merely being uncovered at reading speed must always be skippable, or the kindness
          // becomes an artificial wait — which is the exact failure of every "realistic typing"
          // effect that cannot be interrupted.
          <button
            type="button"
            onClick={onSkipReveal}
            className="mt-1 text-[10.5px] text-[var(--cf-accent)] hover:underline"
          >
            {t("chat.skipReveal")}
          </button>
        )}
      </div>
    </Fragment>
  );
});

/** The line under the last turn a conversation brought from the assistant panel's repository chat:
 *  everything above it was asked there. */
function MovedMark({ repo, at, locale }: { repo: string; at: string | null; locale: string }) {
  const t = useT();
  const when = at ? new Date(at).toLocaleDateString(locale, { day: "numeric", month: "short" }) : "";
  const label = [t("chat.movedFromAssistant"), repo, when].filter(Boolean).join(" · ");
  return (
    <div role="separator" aria-label={label} className="flex items-center gap-2 py-1">
      <div className="h-px flex-1 bg-[var(--cf-border)]" />
      <span className="flex min-w-0 items-center gap-1 text-[11px] text-[var(--cf-text-muted)]">
        <MessageSquareShare size={11} className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <div className="h-px flex-1 bg-[var(--cf-border)]" />
    </div>
  );
}

/**
 * The top of a thread started from another with "continuar en un hilo nuevo": where it came from,
 * which engine summarised it, and the summary itself, word for word — the same rule as
 * `CompactionMark`: what the engine is handed instead of a conversation is shown, not described.
 * The way back is offered while that thread is still in the list; deleted, it does not matter (the
 * user's words) — this thread is whole without it.
 */
function ContinuedMark({ from, linked, startOpen }: { from: ChatContinuation; linked: boolean; startOpen: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(startOpen);
  const title = from.title || t("chat.untitled");
  return (
    <div className="py-1">
      <div className="flex items-center gap-2">
        <div className="h-px flex-1 bg-[var(--cf-border)]" />
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 max-w-[80%] items-center gap-1.5 rounded-full border border-[var(--cf-border)] px-2 py-0.5 text-[10.5px] text-[var(--cf-text-muted)] transition-colors hover:border-[var(--cf-accent)] hover:text-[var(--cf-text)]"
        >
          <Forward size={10} className="shrink-0" />
          <span className="truncate">{t("chat.continuedFrom", { title })}</span>
          <ChevronDown size={10} className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        <div className="h-px flex-1 bg-[var(--cf-border)]" />
      </div>
      {open && (
        <div className="mt-2 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-3">
          <p className="mb-1.5 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
            {t("chat.continuedExplains", { engine: modelRouteLabel(from.provider, from.model, t), n: from.turns })}
          </p>
          {/* Not Markdown, for `CompactionMark`'s reason: this is the literal text the engine got. */}
          <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--cf-text)]">
            {from.summary}
          </p>
          {linked && (
            <button
              type="button"
              onClick={() => void useConversationStore.getState().open(from.conversationId)}
              className="mt-2 flex items-center gap-1 text-[10.5px] text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
            >
              <ArrowUpRight size={10} />
              {t("chat.continuedOpenOrigin")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const NO_RESETS: ContextReset[] = [];

/** Where a moved thread's context started again in the assistant — the lines the assistant drew
 *  there, carried here: a `/clear`, or a turn that ran as another account. */
function ContextMark({ reset }: { reset: ContextReset }) {
  const t = useT();
  const accountName = useAccountName();
  if (reset.reason === "account") {
    const label = t("assistant.accountBreak");
    const detail = t("assistant.accountBreakHint", { account: accountName(reset.provider ?? "", reset.accountId ?? null) });
    return (
      <div role="separator" aria-label={`${label}. ${detail}`} title={detail} className="flex items-center gap-2 py-1">
        <div className="h-px flex-1 bg-[color-mix(in_oklab,var(--cf-warning)_40%,transparent)]" />
        <span className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-[var(--cf-warning)]">
          <UsersRound size={11} className="shrink-0" />
          <span className="truncate">{label}</span>
        </span>
        <div className="h-px flex-1 bg-[color-mix(in_oklab,var(--cf-warning)_40%,transparent)]" />
      </div>
    );
  }
  const label = t("assistant.contextCleared");
  return (
    <div role="separator" aria-label={label} className="flex items-center gap-2 py-1">
      <div className="h-px flex-1 bg-[var(--cf-border)]" />
      <span className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-[var(--cf-text-muted)]">
        <Eraser size={11} className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <div className="h-px flex-1 bg-[var(--cf-border)]" />
    </div>
  );
}
