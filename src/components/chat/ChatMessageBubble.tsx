import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SteerTicks } from "./SteerTicks";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Check, ChevronDown, Copy, FoldVertical, CornerDownRight, FileText, GitBranch, History, ImageIcon, Pencil, Puzzle, RefreshCw, Square, Volume2, type LucideIcon } from "lucide-react";
import { speakNow } from "../../lib/speech/speakAnswer";
import { useSpeechStore } from "../../state/speechStore";
import { speakable } from "../../lib/speech/speakable";
import { splitAttachmentNote } from "../../lib/attachmentNote";
import { splitSteers } from "../../lib/chatSteer";
import { hasFollowUps, plainReply, splitFollowUps } from "../../lib/followUps";
import { FollowUpNote } from "./FollowUps";
import { renderChatMarkdown } from "../../lib/chatMarkdown";
import { useChatLocalFiles, type ChatFileOpener } from "./useChatLocalFiles";
import { canOpenRepoFile, openNamedFile } from "../../lib/openRepoFile";
import { useRichChatBlocks } from "./richBlocks";
import { parseClaudeError } from "../../lib/claudeError";
import { modelDisplayLabel, providerDisplayLabel } from "../../lib/aiProviders";
import { useAccountName, useProviderAccounts } from "../../state/aiAccountsStore";
import { useT } from "../../state/languageStore";
import type { AiRunLine } from "../../state/aiRunStore";
import type { TurnUsage } from "../../types/domain";
import { compactTokens, formatCost } from "../../lib/usageFormat";
import { AiErrorBanner } from "../ai/AiErrorBanner";
import { SignInCard, type SignInTarget } from "../ai/SignInCard";
import { AiRunLog, turnSourceCounts } from "../ai/AiRunLog";
import { changedFileMatcher, TurnSources } from "./TurnSources";
import { AiSparkles } from "../common/AiGlyph";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { thinkingFinishMs } from "../../lib/thinkingDesigns";
import { useThinkingDesignStore } from "../../state/thinkingDesignStore";
import { LazyTrace } from "./LazyTrace";
import { CostChip, formatResponseTime, parseStamp, useCopy, useLocale } from "./chatChrome";
import { ProviderGlyph } from "../ai/ProviderGlyph";
import { fenceLabelOf, highlightCodeBlocks, languageOf } from "../../lib/codeHighlight";
import { splitQuestions } from "../../lib/chatQuestions";
import { splitPlan } from "../../lib/chatPlan";
import { splitAlternatives } from "../../lib/chatAlternatives";
import { hideOpenBlock, readableBlocks } from "../../lib/chatBlocks";
import { PlanCard } from "./iterate/PlanCard";
import { AlternativesCard } from "./iterate/AlternativesCard";
import { splitArtifacts } from "../../lib/chatArtifacts";
import { ArtifactCards } from "./ArtifactCards";
import { QuestionCard } from "./QuestionCard";
import { ContextBars } from "./ContextBars";
import { useConversationStore } from "../../state/conversationStore";
import { markCodeRefs, pathsFromToolArgs, resolveCodeRef } from "../../lib/codeRefs";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useTerminalStore } from "../../state/terminalStore";
import { commandsOf, isRunnableFence, pickRunRepo, type RunRepo } from "../../lib/chatCodeRun";
import { parseRunSteps, touchedFiles } from "../../lib/runSteps";
import { parseContextBreakdown } from "../../lib/contextBreakdown";
import { bodyForBlock, fileNameForBlock, pathFromFirstLine } from "../../lib/codeFileName";
import { OutputBar } from "./OutputBar";
import type { ChatOutput } from "../../lib/tauri/chatCommands";
import { writeFileBytes } from "../../lib/tauri/commands";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { activeScheme, useThemeStore } from "../../state/themeStore";
import { ImageChipHover } from "./ImageChipHover";
import { AttachmentNumber } from "./AttachmentBar";
import { CommandRunCard } from "./CommandRunCard";
import { isOutputFile } from "../../lib/chatPrefixes";
import { Tooltip } from "../common/Tooltip";
import { markersIn } from "../../lib/attachmentMarkers";
import { TurnChangesCard, type TurnChangePart } from "../ai/TurnReview";
import type { ContextSource } from "../../lib/editorContext";
import { compactionFigures, type EngineCompaction } from "../../lib/engineCompaction";

/**
 * What a bubble needs to know about a turn.
 *
 * Structural rather than an import of `chatStore.ChatMessage`, and that is the point of the lift:
 * three transcripts render the same turn today — the AI panel's repo chat, the agent console's task
 * thread and the chat workspace — and they are fed by three different stores holding three
 * different row shapes. Naming the *fields* instead of one store's interface lets all three pass
 * what they already have without a conversion layer, and keeps this component from depending on any
 * of them. `chatStore.ChatMessage` is structurally assignable to it, which is why the two existing
 * call sites needed no change beyond the import.
 */
export interface ChatBubbleMessage {
  role: "user" | "assistant";
  content: string;
  /** Response time in milliseconds — assistant turns only, and only under `stamp="full"`. */
  responseTimeMs?: number;
  /** When this turn happened, RFC 3339. */
  createdAt?: string;
  /** Which engine produced this answer — pinned per message rather than read from the current
   *  setting, so a conversation that switched models mid-way still says what each turn ran on. */
  provider?: string;
  model?: string;
  engineVersion?: string;
  /** The account it ran as (`null` the CLI's system one), drawn after the model when the user has
   *  added accounts for that provider; absent when the surface does not record it per turn. */
  accountId?: string | null;
  /** What this turn spent, when the engine reported it — drawn quietly in the stamp. Absent means
   *  nothing was reported, not that it was free. */
  usage?: TurnUsage;
  /** The engine compacted its own session in this turn (Claude's `/compact`, or because it filled)
   *  — drawn as a fact of the turn, so the meter dropping is not a mystery. */
  engineCompaction?: EngineCompaction;
  /** What the engine printed while producing this answer. */
  trace?: AiRunLine[];
  /** The model's reasoning behind this answer, when the engine streamed it. Folded with the trace
   *  into the turn's "Thought for …" line, never shown as part of the answer. */
  thinking?: string;
  /** A reopened turn whose trace was not read with the transcript: its disclosure fetches it by this
   *  id when opened. Ignored when `trace` is already here. */
  traceId?: string;
  /** This turn failed; `content` is the raw engine error, still carrying the quota marker so the
   *  banner can re-derive the billing link when a past conversation is reopened. */
  isError?: boolean;
  isCancelled?: boolean;
  /** On a question: the skill it was sent with, picked in the composer. Told to the engine, never
   *  part of `content` — this is the one place the transcript says it was used. */
  skill?: string;
  /** On a question: the files sent with it, while the turn is live. A stored question names them in
   *  a note at the end of its text instead, which the bubble reads back (`lib/attachmentNote`). */
  attachments?: { name: string; path: string; isImage: boolean }[];
}

/** The turn-level actions the chat workspace hangs off a bubble. All three are "fresh session,
 *  replay the prefix" underneath, which is why each arrives with the number of turns it will
 *  re-send rather than as a bare callback — see `CostChip`. */
export interface ChatBubbleActions {
  onRegenerate?: () => void;
  onEdit?: () => void;
  /** «Volver a este punto», on a question: the conversation, the code or both, as before it. */
  onRewind?: () => void;
  onBranch?: () => void;
  /** How many turns a regenerate/branch/edit from here would replay. */
  replayTurns?: number;
  /** Switch the conversation to a model the CLI itself named when it rejected the configured one.
   *  Lives here rather than on the error banner because the banner is shared with two screens that
   *  have no conversation to re-point — see `AiErrorBanner`, which renders the ids as plain text
   *  when nothing can apply them. */
  onPickModel?: (model: string) => void;
  /** Answers the questions this turn ends with (`lib/chatQuestions`) — sent as the next message.
   *  Only on the latest answer: an earlier one's card just shows what was asked. */
  onAnswer?: (text: string) => void;
  /** The user's message after this answer, for an earlier question card to show which of its
   *  options was chosen (`answersIn`). */
  answeredWith?: string;
  /** Who a failed turn ran as, for a «sign in again and continue» card when the CLI's login
   *  expired (`SignInCard`). Retrying is `onRegenerate`. */
  signIn?: SignInTarget;
  /** Leaves a message written in the composer, unsent — «Pedir que lo corrija» on a process that
   *  failed. Only where the conversation can still go on from here. */
  onDraft?: (text: string) => void;
}

/**
 * How wide and how loud the bubble is.
 *
 * `panel` is the 12px, 85%-width bubble the AI panel and the agent console have always drawn, kept
 * byte-for-byte so this lift is a refactor and not a redesign of two shipped screens.
 *
 * `reading` is the chat workspace's: larger type, far more line height, and — the real difference —
 * **the assistant's turn has no bubble at all**. A reply that fills the column is a document, and
 * wrapping a document in a tinted rounded rectangle is what makes a chat feel like a support widget
 * instead of a page. Only the user's own turns keep a container, because those are the ones the eye
 * needs to find when scrolling back, and they are short.
 */
export type ChatBubbleVariant = "panel" | "reading";

/**
 * Where a code block in an answer can go besides the clipboard — the repository chat's editor. Two
 * more buttons on the block's bar when given: the block at the editor's caret, and the block as a
 * file of the repository (`path` is the one its naming line gives, when it gives a path). Memoised
 * by the caller, like every object this bubble takes.
 */
export interface CodeBlockTarget {
  insert: (code: string) => void;
  apply: (code: string, path: string | null) => void;
  /** The repository this conversation belongs to. The Chat app's active conversation is not the
   *  panel's, so an inline `path:line` link in a panel answer must resolve against this one. */
  projectId?: string;
  /** A workspace chat's repositories: its answers name files across them (`web/src/app.ts`), so a
   *  reference is read by the repository in front of it and only then against `projectId`. */
  spans?: readonly { id: string; local_path: string }[];
}

/** How much the stamp under a turn says. `full` is the AI panel's (duration, engine, model, CLI
 *  version, time); `compact` is the agent console's (engine, model, time) — the difference is
 *  preserved deliberately, because the agent console shows the same facts in its own header and a
 *  second copy under every turn was noise there. */
export type ChatStampDetail = "full" | "compact";

interface ChatMessageBubbleProps {
  message: ChatBubbleMessage;
  variant?: ChatBubbleVariant;
  stamp?: ChatStampDetail;
  /** Text arriving token by token for a turn that has not landed yet. Rendered *instead of*
   *  `message.content`, and deliberately as plain text rather than markdown: half a fenced code
   *  block is not valid markdown, and re-parsing it sixty times a second produces a paragraph that
   *  flickers between prose and a code block as the fence opens. The finished turn re-renders as
   *  markdown once, when it is whole. */
  streamText?: string;
  actions?: ChatBubbleActions;
  /**
   * The engine's resume token for this conversation, when it has one — what the mark beside the
   * answer copies on a click. It is the one identifier a user needs outside this app (`claude
   * --resume <id>` in a terminal, a bug report about one turn) and the only place it was visible
   * was the context meter's tooltip.
   */
  sessionId?: string | null;
  /**
   * Files this turn wrote, and the conversation to save them out of.
   *
   * One object rather than two props because it is all-or-nothing — there is nothing to do with
   * either half alone — and because the caller has to memoise it anyway: this component compares
   * its props by reference, so a fresh object per render would re-render every bubble in the
   * transcript on every token of the one in flight.
   *
   * Absent everywhere but the chat workspace. The AI panel's repo chat and the agent console show
   * the same turns and have no working directory behind them.
   */
  outputs?: { conversationId: string; files: ChatOutput[] };
  /** What an answer with no text says instead of the generic "done" — the caller knows which
   *  command it answered (`/compact`), this bubble does not. */
  emptyText?: string;
  /** The editor a code block can be sent to — the repository chat's. See `CodeBlockTarget`. */
  codeTarget?: CodeBlockTarget;
  /**
   * What CodeFlow put in front of the engine for this answer besides the question («Contexto
   * usado»). Drawn in the stamp row as one more fact about the turn — «2 fuentes ▾» — and opened
   * into its chips on a click. It used to be a row of its own under the turn, outside the answer's
   * column: it lined up with the avatar instead of the text, and two lines of metadata under every
   * answer weighed nearly as much as the answer (user ask, 2026-11-23).
   */
  context?: ContextSource[];
  /**
   * What this turn changed in the repositories, one part per repository — drawn inside the answer,
   * before its footer, as `TurnChangesCard`. It used to sit under the turn, outside its column.
   */
  turnChanges?: readonly TurnChangePart[];
  /** The repository chat's project, where its files open. */
  turnProjectId?: string;
  /** A question's: how many of the messages it carries were answered on their own, further down
   *  (`laterMessages`) — those are drawn there and not under it. */
  answeredLater?: number;
  /** An answer's: the question it answers, for the messages it answered on their own. */
  question?: string;
}

/**
 * One turn in a transcript.
 *
 * Memoised on its props, which is enough because **no store here mutates a message**: a turn is
 * appended whole and its object is never touched again. So an unchanged identity really does mean
 * unchanged content, and the bubble whose content did change still re-renders on the very same
 * commit. Without this, every keystroke in the composer below re-rendered the whole transcript,
 * markdown subtrees and all.
 *
 * **A streaming turn must therefore replace the message object on every chunk, never mutate
 * `content` in place** — a mutating streamer looks frozen on screen and the bug is invisible in
 * review, because the data is correct and only the render is stale. `conversationStore` owes this
 * component that guarantee; `streamText` is the escape hatch that lets it stream without paying a
 * new message object per token, since a string prop compares by value.
 */
const Turn = memo(function Turn({
  message,
  variant = "panel",
  stamp = "full",
  streamText,
  actions,
  outputs,
  emptyText,
  codeTarget,
  sessionId,
  context,
  turnChanges,
  turnProjectId,
  answeredLater = 0,
  question,
}: ChatMessageBubbleProps) {
  const t = useT();
  const [copied, copy] = useCopy();
  // This turn's own reading aloud: the id `say` answered with, and whether the voice is on it now.
  // Matched by id, not by text — the backend reshapes what it says (`speech::speakable`), and two
  // turns can say the same thing.
  const [utterance, setUtterance] = useState<number | null>(null);
  const speakingHere = useSpeechStore((s) => utterance !== null && s.speaking?.id === utterance);
  const reading = variant === "reading";

  // The recorded process behind this answer — "Thought for 15 s · 5 steps", over the answer and
  // beside the avatar, the way the run card it was a moment ago sat there. Drawn for every kind of
  // assistant turn, the failed and the stopped ones included, where "what was it doing when it
  // died?" is the whole question.
  const trace = message.trace;
  const thinking = message.role === "assistant" ? message.thinking : undefined;
  const traceLog =
    (trace && trace.length > 0) || thinking?.trim() ? (
      <AiRunLog
        lines={trace ?? []}
        running={false}
        durationMs={message.responseTimeMs}
        thinking={thinking}
        density={variant}
      />
    ) : message.traceId ? (
      // Reopened: the trace stayed on disk, and is read the first time somebody opens it.
      <LazyTrace traceId={message.traceId} durationMs={message.responseTimeMs} density={variant} />
    ) : null;

  const streaming = streamText !== undefined;
  // A question's files: carried by a live turn, read back out of the note a stored one ends with —
  // shown as chips over the words rather than as a paragraph of absolute paths under them.
  // And what the model read while it answered (`lib/chatSteer`): after the note, which is the
  // question's own, and drawn under it as messages of their own.
  const steered = useMemo(
    () => (message.role === "user" ? splitSteers(message.content) : null),
    [message.role, message.content],
  );
  const noted = useMemo(
    () => (steered ? splitAttachmentNote(steered.question) : null),
    [steered],
  );
  const sentFiles = message.role === "user" ? (message.attachments ?? noted?.files ?? []) : [];
  const copyText = noted?.text ?? message.content;
  const steers = steered ? steered.steers.slice(0, Math.max(0, steered.steers.length - answeredLater)) : [];
  // The questions a finished answer ends with, drawn as a card under it instead of as code.
  // Its artifacts first (`lib/chatArtifacts`): drawn as cards, and out of the text before the
  // questions are looked for, so a block inside one stays the artifact's.
  const lifted = useMemo(
    () => (message.role === "assistant" && !message.isError && !streaming ? splitArtifacts(copyText) : null),
    [message.role, message.isError, streaming, copyText],
  );
  // Then the plan and the alternatives, which a card draws too (`iterate/`).
  const planned = useMemo(() => (lifted ? splitPlan(lifted.text) : null), [lifted]);
  const compared = useMemo(() => (planned ? splitAlternatives(planned.text) : null), [planned]);
  const asked = useMemo(
    () => (compared ? splitQuestions(compared.text) : null),
    [compared],
  );
  /** The answer in words, for the clipboard and the voice: no block's JSON. */
  const wordsOf = () => (message.role === "assistant" ? readableBlocks(copyText) : copyText);
  const body = streaming ? hideOpenBlock(streamText) : (asked?.text ?? copyText);
  // What `/context` printed, drawn as bars under it. Only an answer that says so — a table of tokens
  // in an ordinary answer is that answer's, not the CLI's.
  const contextBreakdown = useMemo(
    () => (message.role === "assistant" && !message.isError && !streaming && /context usage/i.test(copyText) ? parseContextBreakdown(copyText) : null),
    [message.role, message.isError, streaming, copyText],
  );

  // An answer with no text at all is what a CLI command replies with when it just *does* something —
  // Claude's `/clear` and `/compact` answer with an empty result. Said as done rather than drawn as a
  // blank bubble.
  const emptyReply =
    message.role === "assistant" && !message.isError && !message.isCancelled && !streaming && !body.trim();
  const html = useMemo(
    () =>
      message.role === "assistant" && !message.isError && !streaming
        ? markCodeRefs(renderChatMarkdown(emptyReply ? `*${emptyText ?? t("chat.emptyReply")}*` : body))
        : null,
    [message.role, message.isError, streaming, body, emptyReply, emptyText, t],
  );
  /**
   * What `dangerouslySetInnerHTML` is handed — one object for as long as the HTML is the same.
   *
   * **React 19 rewrites `innerHTML` whenever this is a different object**, whatever `__html` holds.
   * It diffs host props by identity and sends a changed one straight to `setProp`, which assigns
   * `innerHTML`; React 18 compared the two strings, React 19 does not. The inline
   * `{{ __html: html }}` this used to be is a new object on every render, so every re-render of the
   * bubble put the sanitised HTML back — and with it threw away everything `useCodeBlockActions`
   * draws on top after the fact: the colours and the bar of every code block. And a bubble
   * re-renders a lot without its text changing. Sending a question flips `actions` on every earlier
   * turn (nothing can be regenerated while a turn runs), and flips it back when the answer lands;
   * the transcript is re-read from disk when a turn ends, which hands every turn a new message
   * object; the copy button's "copied" and the trace disclosure are state of the bubble itself. The
   * effects that draw were keyed on the HTML string, which had not changed, so nothing drew them
   * again — the whole transcript went grey the moment a question was sent, the new answer lost its
   * colours and bars a moment after landing, and only a remount (another chat and back) brought
   * them back.
   *
   * Memoised on the string, the object changes exactly when the markup does, and that is exactly
   * when the effects in `useCodeBlockActions` run again: they are keyed on this same object.
   */
  const markup = useMemo(() => (html === null ? null : { __html: html }), [html]);
  // Parsed at render, not stored: a reopened conversation gets the same billing link and retry
  // advice as the moment it failed, from the raw text kept in the transcript.
  const parsedError = useMemo(
    () => (message.isError ? parseClaudeError(message.content) : null),
    [message.isError, message.content],
  );

  const storeRepoId = useConversationStore((s) => (s.activeId ? (s.byConversation[s.activeId]?.projectId ?? null) : null));
  const repoId = codeTarget?.projectId ?? storeRepoId;
  const spans = codeTarget?.spans;

  const bodyRef = useCodeBlockActions(markup, {
    copy: t("chat.copyCode"),
    copyShort: t("chat.copyCodeShort"),
    copied: t("chat.copied"),
    copyFailed: t("chat.copyFailed"),
    save: t("chat.saveCode"),
    fileStem: t("chat.codeFileStem"),
    insert: t("chat.insertCode"),
    apply: t("chat.applyCode"),
    run: t("chat.runCode"),
    runShort: t("chat.runCodeShort"),
    runIn: t("chat.runCodeIn"),
    runPick: t("chat.runCodePick"),
    runNoRepo: t("chat.runCodeNoRepo"),
  }, codeTarget, { repoId, spans });

  // Hovering a reference shows the full path it names, the way the source chips under the answer
  // do — resolved against the files this turn read or changed, then any path its commands and
  // searches were given (a file touched through the shell), then the repository for a
  // folder-qualified one. Set on the DOM after the fact: the HTML is memoised on the text alone, and
  // a trace can arrive after it.
  const touchedPaths = useMemo(() => {
    const steps = parseRunSteps(trace);
    const files = touchedFiles(steps, Infinity).map((f) => f.path);
    const fromArgs = pathsFromToolArgs(steps.filter((s) => s.kind === "tool" && s.arg).map((s) => s.arg));
    return [...files, ...fromArgs.filter((p) => !files.includes(p))];
  }, [trace]);
  const repoRoot = useWorkspaceStore((s) => {
    if (!repoId) return null;
    for (const list of Object.values(s.projectsByWorkspace)) {
      const found = list.find((p) => p.id === repoId);
      if (found) return found.local_path;
    }
    return null;
  });
  // A reference to a file of one of the app's repositories opens in the editor, at its line; one
  // that names nothing the app has stays text. `repoId` is what a relative path is read against.
  const fileOpener = useMemo<ChatFileOpener>(
    () => ({
      can: (path) => canOpenRepoFile(path, repoId, spans),
      open: (path, line) => void openNamedFile(path, line, repoId, spans),
    }),
    [repoId, spans],
  );
  useChatLocalFiles(
    bodyRef,
    markup,
    repoRoot,
    {
      loading: t("editor.loading"),
      failed: t("chat.localImageFailed"),
    },
    fileOpener,
  );
  const openRefHint = t("chat.openRefHint");
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    for (const code of el.querySelectorAll<HTMLElement>("code[data-ref]")) {
      const full = resolveCodeRef(code.dataset.ref!, touchedPaths, repoRoot);
      if (full) code.title = full;
      else code.removeAttribute("title");
      // Said to assistive technology and the keyboard too: a reference that opens is a link.
      if (fileOpener.can(full ?? code.dataset.ref!)) {
        code.setAttribute("role", "link");
        code.tabIndex = 0;
        code.style.cursor = "pointer";
        code.setAttribute("aria-description", openRefHint);
      } else {
        code.removeAttribute("role");
        code.removeAttribute("tabindex");
        code.removeAttribute("aria-description");
        code.style.cursor = "";
      }
    }
  }, [bodyRef, markup, touchedPaths, repoRoot, fileOpener, openRefHint]);

  // Mermaid as a diagram, `$…$` as KaTeX, HTML as a preview on request — after the code bars, which it hangs on.
  const darkTheme = useThemeStore((s) => s.resolved) === "dark";
  useRichChatBlocks(bodyRef, markup, darkTheme, {
    preview: t("chat.htmlPreview"),
    hidePreview: t("chat.htmlPreviewHide"),
    diagramFailed: t("chat.diagramFailed"),
  });

  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sources = context && context.length > 0 ? context : null;
  // «N fuentes» counts everything the turn drew on but did not change: the context it was given,
  // the files it read and what it consulted. What it changed is the card under the answer.
  const excludeChanged = useMemo(() => changedFileMatcher(turnChanges), [turnChanges]);
  const drewOn = useMemo(() => turnSourceCounts(streamText === undefined ? trace : undefined, excludeChanged), [trace, excludeChanged, streamText]);
  const hasSources = !!sources || drewOn.files + drewOn.consulted > 0;
  const stampRow = (
    <ChatStamp
      message={message}
      detail={stamp}
      sources={sources}
      drewOn={drewOn.files + drewOn.consulted}
      sourcesOpen={sourcesOpen}
      onToggleSources={hasSources ? () => setSourcesOpen((open) => !open) : undefined}
    />
  );
  const sourcesRow =
    hasSources && sourcesOpen ? (
      <TurnSources context={sources} trace={trace} exclude={excludeChanged} counts={drewOn} density={variant} projectId={repoId} />
    ) : null;
  const isUser = message.role === "user";

  // An answer still being written: the bare words and a caret. It is drawn inside the run card's
  // column (`AiRunLog`'s children), beside the mark that is writing it, so it carries no avatar of
  // its own; it re-renders as markdown once, when it is whole.
  if (streaming) {
    return (
      <div
        className={`min-w-0 select-text wrap-anywhere text-[var(--cf-text)] ${
          reading ? "text-[15px] leading-[1.75]" : "text-[12px] leading-relaxed"
        }`}
      >
        <span className="whitespace-pre-wrap">
          {body}
          <span aria-hidden="true" className="cf-caret" />
        </span>
      </div>
    );
  }

  /**
   * An assistant turn: the avatar in the gutter and everything the turn said in the column beside
   * it — the two columns the run card used while it ran, so the answer lands where it was written.
   * The column is nudged down when it opens on the answer itself, to sit the first line level with
   * the avatar's middle; the "Thought for…" line is nudged the same way.
   */
  const assistantTurn = (content: ReactNode) => (
    <div
      data-at={message.createdAt}
      className={`group grid grid-cols-[auto_minmax(0,1fr)] ${reading ? "gap-x-3" : "gap-x-2.5"} ${
        message.isError ? "-ml-2 border-l-2 border-[var(--cf-danger)] pl-2" : ""
      }`}
    >
      <AssistantAvatar
        reading={reading}
        landedAt={message.createdAt}
        failed={!!message.isError}
        speaking={speakingHere}
        sessionId={sessionId}
        provider={message.provider ?? undefined}
      />
      <div className={`min-w-0 space-y-1.5 ${reading ? "pt-[5px]" : "pt-[2px]"}`}>
        {traceLog}
        {content}
      </div>
    </div>
  );

  if (parsedError?.setup?.kind === "not-signed-in" && actions?.signIn) {
    return assistantTurn(
      <>
        <SignInCard target={actions.signIn} raw={message.content} onRetry={actions.onRegenerate} compact={!reading} />
        {stampRow}
      </>,
    );
  }

  if (parsedError) {
    return assistantTurn(
      <>
        {/* The provider is taken from the turn, not from the current routing: a conversation
            reopened after the route changed must still be told which engine actually failed, or
            the remedy names the wrong CLI's install command. */}
        <AiErrorBanner
          error={parsedError}
          compact
          provider={message.provider ?? undefined}
          onPickModel={actions?.onPickModel}
        />
        {stampRow}
      </>,
    );
  }

  if (message.isCancelled) {
    return assistantTurn(
      <>
        {/* `w-fit`: a dashed box stretched across the column would read as an error banner rather
            than a footnote. */}
        <div className="flex w-fit items-center gap-1.5 rounded-lg border border-dashed border-[var(--cf-border)] px-2.5 py-1 text-[11px] text-[var(--cf-text-muted)]">
          <Square size={9} className="fill-current" />
          {t("ai.runStopped")}
        </div>
        {stampRow}
      </>,
    );
  }

  // The user's own turn is the one bubble left: neutral rather than accent-washed, sized to its
  // words, its tight corner on its own side. The reply has no bubble at all — a reply that fills
  // the column is a document, and a tinted rectangle round a document is what makes a chat feel
  // like a support widget instead of a page.
  const userShell = reading
    ? "ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-[18px] rounded-br-md px-4 py-2.5 text-[14px] leading-[1.7]"
    : "ml-auto w-fit max-w-[88%] whitespace-pre-wrap rounded-[14px] rounded-br-[5px] px-3 py-1.5 text-[12px] leading-relaxed";

  /*
    One row under the turn: what it cost, and what you can do about it.

    The row takes the side its turn is on, and the stamp takes the *outer* edge of it: left of the
    controls under an assistant's answer, right of them under a user's bubble. A transcript is read
    as two columns, and metadata that always starts at the left margin detaches from the short
    right-aligned bubble it belongs to and reads as if it were the reply's.

    The stamp is the only part drawn at rest; the controls appear when the turn is hovered (or
    focused, so the keyboard can reach what the mouse uncovers), on whichever side faces the middle
    of the column, so they grow into empty space instead of pushing the stamp.

    The AI panel's turns wear the same row, smaller. Copy and read-aloud used to ride the corner of
    the turn there, two bordered squares over its first line — the user asked for them under the
    answer, beside the stamp, where they are in the chat workspace (2026-10-09). `-my-1` keeps the
    row the stamp's height, so the transcript does not grow by a button under every turn.

    While the turn is being read aloud the row stays up without a hover, and read-aloud has become
    its stop: the way out of a long reading has to be where it was started, and findable without
    knowing to hover (the user's ask, 2026-10-09). The bar's «Hablando» stops it too.
  */
  const controls = (
    <div
      className={`flex items-center gap-0.5 transition-opacity ${
        speakingHere ? "opacity-100" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100 hover:opacity-100"
      } ${reading ? "" : "-my-1"}`}
    >
      <BubbleAction icon={copied ? Check : Copy} label={t("chat.copyMessage")} onClick={() => copy(isUser && steers.length > 0 ? [copyText, ...steers.map((steer) => splitAttachmentNote(steer).text)].join("\n\n") : wordsOf())} done={copied} dense={!reading} />
      {!isUser &&
        (speakingHere ? (
          <BubbleAction
            icon={Square}
            label={t("speech.stop")}
            onClick={() => useSpeechStore.getState().stop()}
            live
            dense={!reading}
          />
        ) : (
          <BubbleAction
            icon={Volume2}
            label={t("speech.readAloud")}
            onClick={() => void speakNow(speakable(copyText), "message").then(setUtterance)}
            dense={!reading}
          />
        ))}
      {actions?.onRegenerate && (
        <BubbleAction
          icon={RefreshCw}
          label={t("chat.regenerate")}
          onClick={actions.onRegenerate}
          cost={actions.replayTurns}
          costTitle={t("chat.replayCost", { n: actions.replayTurns ?? 0 })}
        />
      )}
      {actions?.onEdit && (
        <BubbleAction
          icon={Pencil}
          label={t("chat.editMessage")}
          onClick={actions.onEdit}
          cost={actions.replayTurns}
          costTitle={t("chat.replayCost", { n: actions.replayTurns ?? 0 })}
        />
      )}
      {actions?.onRewind && <BubbleAction icon={History} label={t("iterate.rewind.title")} onClick={actions.onRewind} dense={!reading} />}
      {actions?.onBranch && (
        <BubbleAction
          icon={GitBranch}
          label={t("chat.branchHere")}
          onClick={actions.onBranch}
          cost={actions.replayTurns}
          costTitle={t("chat.replayCost", { n: actions.replayTurns ?? 0 })}
        />
      )}
    </div>
  );

  if (isUser) {
    return (
      // `data-turn`: the transcripts leave more room above a question than between it and its
      // answer, so each exchange reads as one (user ask, 2026-11-23).
      <div data-turn="question" data-at={message.createdAt} className="group space-y-1">
        <div
          // Selectable as a bubble: a user's own turn renders as a bare string, and would otherwise
          // be the one kind of message you couldn't quote back. `wrap-anywhere`: a pasted log or
          // stack trace is mostly paths with no space to break at.
          className={`relative min-w-0 select-text wrap-anywhere bg-[color-mix(in_oklab,var(--cf-text)_6%,var(--cf-surface))] text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-border)] ${userShell}`}
        >
          {message.skill && (
            <span className="mb-1 flex items-center gap-1 font-mono text-[11px] text-[var(--cf-text-muted)]">
              <Puzzle size={11} className="shrink-0" />
              {message.skill}
            </span>
          )}
          {sentFiles.length > 0 && <SentFileChips files={sentFiles} text={typeof body === "string" ? body : ""} />}
          {sentFiles.length > 0 && typeof body === "string" ? withAttachmentRefs(body, sentFiles) : body}
        </div>
        {/* Written while the answer was being made, and read by the model in that same turn. Each
            its own small bubble under the question, dashed-edged like the queue it came from. */}
        {steers.length > 0 && (
          <div className="flex flex-col items-end gap-1">
            <span className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--cf-text-muted)]">
              <CornerDownRight size={10} className="shrink-0" />
              {t("chat.steeredLabel")}
            </span>
            {steers.map((steer, index) => {
              // A message offered with files carries their note, as a question does.
              const { text, files } = splitAttachmentNote(steer);
              return (
                <div
                  key={index}
                  className={`min-w-0 select-text wrap-anywhere border border-dashed border-[var(--cf-border-strong)] bg-[color-mix(in_oklab,var(--cf-text)_4%,var(--cf-surface))] text-[var(--cf-text)] ${userShell}`}
                >
                  {files.length > 0 && <SentFileChips files={files} text={text} />}
                  {files.length > 0 ? withAttachmentRefs(text, files) : text}
                  {/* «Visto»: the model took it in this very turn — the reason it is here at all. */}
                  <span className="mt-0.5 flex justify-end">
                    <SteerTicks stage="read" showLabel />
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {/* The time under your own question shows with its controls, on hover: you know what you
            asked, and a stamp under every bubble was one more line between an answer and the next
            question (user ask, 2026-11-23). */}
        <div
          className={`flex items-center justify-end gap-1.5 transition-opacity opacity-0 focus-within:opacity-100 group-hover:opacity-100 ${
            reading ? "pt-0.5" : ""
          }`}
        >
          {controls}
          {stampRow}
        </div>
      </div>
    );
  }

  return assistantTurn(
    <>
      <div
        className={`relative min-w-0 select-text wrap-anywhere text-[var(--cf-text)] ${
          reading ? "text-[15px] leading-[1.75]" : "text-[12px] leading-relaxed"
        }`}
      >
        {markup !== null ? (
          <div
            ref={bodyRef}
            // The reading variant takes `cf-markdown-preview` on its own — the app's document
            // style, 13.5px at 1.65 — where the panel adds `cf-markdown-chat` to squeeze it to
            // 12px. That is the whole typographic difference between a page and a sidebar.
            className={`cf-markdown-preview ${reading ? "cf-chat-reading" : "cf-markdown-chat"}`}
            // The memoised object, never an inline `{{ __html }}` — see `markup`.
            dangerouslySetInnerHTML={markup}
          />
        ) : (
          body
        )}
      </div>
      {contextBreakdown && <ContextBars breakdown={contextBreakdown} />}
      {lifted && lifted.artifacts.length > 0 && <ArtifactCards artifacts={lifted.artifacts} projectId={codeTarget?.projectId ?? null} />}
      {compared?.alternatives && (
        <AlternativesCard alternatives={compared.alternatives} open={!!actions?.onAnswer} answeredWith={actions?.answeredWith} asked={question ?? ""} />
      )}
      {planned?.plan && <PlanCard plan={planned.plan} />}
      {asked && asked.questions.length > 0 && <QuestionCard questions={asked.questions} onAnswer={actions?.onAnswer} answeredWith={actions?.answeredWith} />}
      {/* What the turn read and consulted is behind «N fuentes» in the stamp line (`TurnSources`);
          under the answer stay the files it wrote and the files it changed — what you act on. */}
      {outputs && outputs.files.length > 0 && (
        <div className="pt-0.5">
          <OutputBar conversationId={outputs.conversationId} files={outputs.files} label={false} />
        </div>
      )}
      {turnChanges && turnChanges.length > 0 && <TurnChangesCard parts={turnChanges} projectId={turnProjectId} />}
      <div className="flex items-center gap-1.5">
        {stampRow}
        {controls}
      </div>
      {sourcesRow}
    </>,
  );
});

/**
 * One turn of a transcript — or several messages, when the turn went on after its first answer: the
 * conversation that ran beside the processes it left in the background is one stored reply
 * (`lib/followUps`), drawn here as what it was. The first answer keeps how it was reached; the last
 * one, what the whole turn left (its files, its stamp, its actions).
 */
export const ChatMessageBubble = memo(function ChatMessageBubble(props: ChatMessageBubbleProps) {
  const { message, streamText } = props;
  if (streamText !== undefined) return <Turn {...props} streamText={plainReply(streamText)} />;
  if (message.role !== "assistant" || message.isError || !hasFollowUps(message.content)) return <Turn {...props} />;
  return <TurnWithFollowUps {...props} />;
});

function TurnWithFollowUps({ question, ...props }: ChatMessageBubbleProps) {
  const { message, variant = "panel", actions, sessionId, codeTarget, stamp } = props;
  const pieces = useMemo(() => {
    const { answer, parts } = splitFollowUps(message.content);
    const steers = question ? splitSteers(question).steers : [];
    let next = steers.length - parts.filter((part) => part.kind === "user").length;
    const lastAnswer = parts.map((part) => part.kind).lastIndexOf("answer");
    const plain = { role: "assistant" as const, provider: message.provider, model: message.model };
    const after = { ...message, trace: undefined, traceId: undefined, thinking: undefined, responseTimeMs: undefined };
    return {
      first: lastAnswer === -1 ? { ...message, content: answer } : { ...plain, content: answer, trace: message.trace, traceId: message.traceId, thinking: message.thinking, responseTimeMs: message.responseTimeMs },
      whole: lastAnswer === -1,
      rest: parts.map((part, i) => {
        if (part.kind === "user") return { note: null, said: { role: "user" as const, content: steers[next++] ?? "" }, last: false };
        if (part.kind === "answer") return { note: null, said: { ...(i === lastAnswer ? after : plain), content: part.text }, last: i === lastAnswer };
        return { note: part, said: null, last: false };
      }),
    };
  }, [message, question]);
  const shared = { variant, sessionId, codeTarget, stamp };
  return (
    <div className={variant === "reading" ? "space-y-5" : "space-y-3"}>
      {pieces.whole ? <Turn {...props} message={pieces.first} /> : <Turn {...shared} message={pieces.first} />}
      {pieces.rest.map(({ note, said, last }, i) => {
        if (note) return <FollowUpNote key={i} part={note} reading={variant === "reading"} onDraft={actions?.onDraft} />;
        // The words of a message this transcript does not have (a shared chat's) leave no hole.
        return said?.content ? <Turn key={i} {...(last ? props : shared)} message={said} /> : null;
      })}
    </div>
  );
}

/** How recently a turn must have landed for its avatar to arrive by way of the thinking mark. */
const SETTLE_WINDOW_MS = 4000;

/** Module-level, so the speaking orb is handed the same object every render (as `SpeechActivity`). */
const SPEAKING = { phase: "speak" } as const;

/**
 * The assistant's mark beside its turn.
 *
 * A turn that has only just landed first shows the thinking mark resolving — the run card that sat
 * in this gutter a moment ago, finishing — and then the avatar springs in in its place. How long
 * that takes is the design's own finish (`thinkingFinishMs`: a brief resolve for most, a little
 * show for the ones built around it). A turn that failed plays the mark's failure instead — red, no
 * celebration. A turn read back from history is simply the avatar:
 * replaying that for every old message would be a flourish pretending something had just happened.
 *
 * While the turn is read aloud the mark comes back speaking — breathing with the voice, as it does
 * in the bar's «Hablando» — so the reading is seen on the answer it is reading.
 */
function AssistantAvatar({
  reading,
  landedAt,
  failed,
  speaking,
  sessionId,
  provider,
}: {
  reading: boolean;
  landedAt?: string;
  failed: boolean;
  speaking: boolean;
  /** The engine's resume token for this conversation; the mark copies it on a click. */
  sessionId?: string | null;
  /** Which engine answered, for the line that confirms the copy. */
  provider?: string;
}) {
  const [settling, setSettling] = useState(() => {
    const when = parseStamp(landedAt);
    const age = when ? Date.now() - when.getTime() : -1;
    return age >= 0 && age < SETTLE_WINDOW_MS;
  });
  const [arrived] = useState(settling);
  const design = useThinkingDesignStore((s) => s.design);
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), thinkingFinishMs(design));
    return () => clearTimeout(timer);
  }, [settling, design]);
  const box = reading ? "h-8 w-8" : "h-[22px] w-[22px]";
  const t = useT();

  /**
   * The mark is the one thing beside every answer, so it is where the turn's identity belongs: a
   * click copies the engine's session id. Only where there is one — a thread that has never
   * resumed, or whose session a compaction replaced, has nothing to copy, and a control that
   * copies an empty string is worse than no control.
   */
  const copySession = sessionId?.trim()
    ? () => {
        const id = sessionId.trim();
        void navigator.clipboard.writeText(id);
        // Which engine's session, because a resume token is only good to the CLI that minted it.
        // Without a provider on the turn — an old row — the line says the id and stops there
        // rather than naming an engine it does not know.
        const engine = providerDisplayLabel(provider ?? "", t);
        useToastStore
          .getState()
          .pushToast(engine ? t("chat.sessionCopied", { id, provider: engine }) : t("chat.sessionCopiedPlain", { id }), "success");
      }
    : null;

  const mark = (
    <span className={`flex ${box} shrink-0 items-center justify-center`}>
      {speaking ? (
        <ThinkingOrb size={reading ? "card" : "md"} activity={SPEAKING} />
      ) : settling ? (
        // A turn that failed ends red — the mark's failure, not its celebration.
        <ThinkingOrb size={reading ? "card" : "md"} activity={failed ? { failed: true } : { done: true }} />
      ) : (
        <span
          className={`flex ${box} items-center justify-center rounded-full bg-[var(--cf-surface-raised)] shadow-[inset_0_0_0_1px_var(--cf-border)] ${
            arrived ? "cf-avatar-in" : ""
          }`}
        >
          <AiSparkles size={reading ? 15 : 11} />
        </span>
      )}
    </span>
  );

  if (!copySession) return mark;
  return (
    // `self-start` and the mark's own size, both load-bearing. This is a cell of the turn's grid,
    // and a grid item stretches by default: a button with no height of its own grew to the height
    // of the whole answer, which centred the glyph in the middle of a long turn instead of beside
    // its first line — and left the tooltip to appear at the edge of a box several screens tall,
    // which is what "the tooltip shows up wherever it likes" was. The plain `mark` never did this
    // because its height is fixed.
    <button
      type="button"
      onClick={copySession}
      title={t("chat.copySession")}
      aria-label={t("chat.copySession")}
      className={`flex ${box} shrink-0 cursor-pointer items-center justify-center self-start rounded-full`}
    >
      {mark}
    </button>
  );
}

/** One control on the hover row under a turn. */
function BubbleAction({
  icon: Icon,
  label,
  onClick,
  done,
  cost,
  costTitle,
  dense,
  live,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  done?: boolean;
  cost?: number;
  costTitle?: string;
  /** The AI panel's size: a 11px glyph in a 20px target, beside a 10.5px stamp. */
  dense?: boolean;
  /** Something running that this control ends — the stop of a reading aloud: in the accent, its
   *  glyph filled, so it reads as the one thing to press while the voice goes on. */
  live?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`flex items-center gap-1 rounded-md transition-colors hover:bg-[var(--cf-hover)] ${
        live ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
      } ${dense ? "h-5 min-w-5 justify-center px-1" : "px-1.5 py-1"}`}
    >
      <Icon
        size={live ? (dense ? 9 : 10) : dense ? 11 : 12}
        className={done ? "text-[var(--cf-success)]" : live ? "fill-current" : undefined}
      />
      {cost !== undefined && cost > 0 && costTitle && <CostChip turns={cost} title={costTitle} />}
    </button>
  );
}


/** The words on a code block's bar, translated by the caller. */
interface CodeBlockLabels {
  /** The copy button's tooltip — "Copiar el código". */
  copy: string;
  /** Its visible word — "Copiar". */
  copyShort: string;
  /** What that word becomes for a moment after it worked — "Copiado". */
  copied: string;
  copyFailed: string;
  save: string;
  /** The generic stem a saved block falls back to — "snippet", "fragmento". */
  fileStem: string;
  /** «Insertar en el editor» and «Aplicar al archivo…», drawn only with a `CodeBlockTarget`. */
  insert: string;
  apply: string;
  /** The ▶ on a shell block: its tooltip, its word, the tooltip naming the repository («Ejecutar en
   *  la terminal de {repo}»), the picker's heading, and what is said when there is no repository. */
  run: string;
  runShort: string;
  runIn: string;
  runPick: string;
  runNoRepo: string;
}

/** Where a shell block can run: the chat's repository, or a workspace chat's repositories. */
interface CodeRunScope {
  repoId: string | null;
  spans?: readonly { id: string; local_path: string }[];
}

/** The repositories a block of this chat may run in, named as the app names them. A repository
 *  chat has one; a workspace chat its own; a chat tied to none, the active workspace's. */
function runCandidates(scope: CodeRunScope): RunRepo[] {
  const { projectsByWorkspace, activeWorkspaceId } = useWorkspaceStore.getState();
  const all = Object.values(projectsByWorkspace).flat();
  const byId = new Map(all.map((project) => [project.id, project]));
  const named = (id: string, path: string): RunRepo => ({ id, name: byId.get(id)?.name ?? path.split(/[\\/]/).pop() ?? path, path });
  if (scope.spans && scope.spans.length > 0) return scope.spans.map((span) => named(span.id, span.local_path));
  if (scope.repoId) {
    const project = byId.get(scope.repoId);
    return project ? [named(project.id, project.local_path)] : [];
  }
  return (activeWorkspaceId ? (projectsByWorkspace[activeWorkspaceId] ?? []) : []).map((project) => named(project.id, project.local_path));
}

/** The text right before a block — its paragraph and the ones above it — where an answer says where
 *  a command runs («desde la carpeta de api»). The last ~800 characters are plenty. */
function textBefore(frame: HTMLElement, host: HTMLElement): string {
  let text = "";
  for (let node: HTMLElement | null = frame; node && node !== host && text.length < 800; node = node.parentElement) {
    for (let sib = node.previousElementSibling; sib && text.length < 800; sib = sib.previousElementSibling) {
      text = `${sib.textContent ?? ""}\n${text}`;
    }
  }
  return text.slice(-800);
}

/** A small list under the ▶ to choose the repository when the answer does not say which. Plain DOM,
 *  like the bar it hangs from; gone on a choice, Escape, or a click anywhere else. */
function openRunPicker(anchor: HTMLElement, heading: string, repos: readonly RunRepo[], choose: (repo: RunRepo) => void) {
  document.querySelector(".cf-chat-run-menu")?.remove();
  const menu = document.createElement("div");
  menu.className = "cf-chat-run-menu";
  menu.setAttribute("role", "menu");
  const title = document.createElement("div");
  title.className = "cf-chat-run-menu-title";
  title.textContent = heading;
  menu.append(title);
  const close = () => {
    menu.remove();
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", onKey, true);
  };
  const outside = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  for (const repo of repos) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "cf-chat-run-menu-item";
    item.setAttribute("role", "menuitem");
    item.textContent = repo.name;
    item.title = repo.path;
    item.addEventListener("click", () => {
      close();
      choose(repo);
    });
    menu.append(item);
  }
  document.body.append(menu);
  const box = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
  menu.style.top = `${box.bottom + 4}px`;
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", onKey, true);
  (menu.querySelector(".cf-chat-run-menu-item") as HTMLElement | null)?.focus();
}

/**
 * Lucide's `copy`, `check` and `download` (lucide-react 1.25), as data: these buttons are built
 * outside React (see `useCodeBlockActions`), so they cannot render the components — but they draw
 * the same glyphs every other copy and save control in the app draws. The Unicode marks they
 * replaced (⧉, ↓) came out in whatever font the platform happened to have for them.
 */
type IconShape = readonly [tag: string, attributes: Readonly<Record<string, string>>];
const COPY_ICON: readonly IconShape[] = [
  ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
  ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }],
];
const CHECK_ICON: readonly IconShape[] = [["path", { d: "M20 6 9 17l-5-5" }]];
const INSERT_ICON: readonly IconShape[] = [
  ["path", { d: "M12 20h-1a2 2 0 0 1-2-2 2 2 0 0 1-2 2H6" }],
  ["path", { d: "M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7" }],
  ["path", { d: "M5 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1" }],
  ["path", { d: "M6 4h1a2 2 0 0 1 2 2 2 2 0 0 1 2-2h1" }],
  ["path", { d: "M9 6v12" }],
];
const APPLY_ICON: readonly IconShape[] = [
  ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
  ["path", { d: "M9 10h6" }],
  ["path", { d: "M12 13V7" }],
  ["path", { d: "M9 17h6" }],
];
const PLAY_ICON: readonly IconShape[] = [["polygon", { points: "6 3 20 12 6 21 6 3" }]];
const DOWNLOAD_ICON: readonly IconShape[] = [
  ["path", { d: "M12 15V3" }],
  ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
  ["path", { d: "m7 10 5 5 5-5" }],
];

function icon(shapes: readonly IconShape[]): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const frame: Record<string, string> = {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  };
  for (const [name, value] of Object.entries(frame)) svg.setAttribute(name, value);
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}

/** One button on a code block's bar: an icon, and a word when `text` is given. */
function barButton(shapes: readonly IconShape[], title: string, text?: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cf-chat-code-btn";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.append(icon(shapes));
  if (text) {
    const word = document.createElement("span");
    word.className = "cf-chat-code-btn-text";
    word.textContent = text;
    button.append(word);
  }
  return button;
}

/**
 * Frames every code block in a rendered answer: a bar over it that names the language and carries
 * Copy and Save, always on screen.
 *
 * Done to the DOM after the fact rather than in the markdown pipeline, and that is a deliberate
 * trade rather than laziness. `renderMarkdown` runs `marked` and then DOMPurify, and the sanitiser
 * is the whole reason that function exists — a model's answer is untrusted text. Injecting a
 * `<button onclick=...>` into the HTML string means either weakening the DOMPurify config to let
 * event attributes through (no) or teaching it a bespoke allowance for one element (a hole in the
 * one defence this path has, opened for a convenience). Appending a real DOM node with a real React
 * -free listener afterwards touches none of that: the sanitiser still sees, and still cleans, every
 * byte that came from the model.
 *
 * # Why a bar, and why in both variants
 *
 * This used to be a pair of 22px glyph buttons in the block's corner that appeared only under the
 * pointer, and only in the reading variant. Invisible at rest is invisible in practice: nothing on
 * screen said a block could be copied, a screenshot never showed the control, and the report that
 * retired it was simply that the code "has no copy". A bar costs one short line above the block and
 * no width, which is also why the panel variant — whose 12px sidebar blocks were too narrow to give
 * a corner to — can have one too: its bar keeps the icons and drops the word.
 *
 * # Why it draws again, and when
 *
 * Everything here — the bars and, in the effect before them, the colours — is drawn on markup React
 * owns, and lasts exactly as long as React leaves that markup alone. React replaces it wholesale
 * whenever `dangerouslySetInnerHTML` is handed a different object, so both effects are keyed on
 * that same object (`markup` in the bubble, memoised on the HTML): every write React makes is
 * followed by a pass that draws on the new markup. A theme switch re-runs the colours, a language
 * switch the bars — the cleanup unwraps every frame first, so a block never gets a second bar.
 *
 * Layout effects rather than passive ones. A layout effect's cleanup runs inside the commit that
 * wrote the new markup, ahead of any `MutationObserver` callback (a microtask), so the observer
 * below is disconnected before it hears of that write. A passive cleanup is only that early for a
 * synchronous render; after any other, a pass bound to the old markup would decorate the new one
 * and then be undone by the pass that replaces it. It also puts the bars — and, once Monaco is in,
 * the colours (see `loadedMonaco` in `lib/codeHighlight`) — in the same frame as the markup they
 * belong to, whatever priority the render ran at.
 *
 * That observer is the second line: a redraw whenever the host's children are replaced by anything
 * the keys do not see. Nothing does today — the memo is what guarantees it — but the failure it
 * guards against was silent and total (every block in the transcript went grey while an answer was
 * being written, and nothing brought it back short of a remount), and the idiomatic spelling of the
 * prop, an inline `{{ __html: html }}`, is precisely the one that brings it back. With the observer
 * such a rewrite costs a redraw, not the colours.
 */
function useCodeBlockActions(markup: { __html: string } | null, labels: CodeBlockLabels, target?: CodeBlockTarget, runScope?: CodeRunScope) {
  const { copy: copyLabel, copyShort, copied, copyFailed, save: saveLabel, fileStem, insert: insertLabel, apply: applyLabel } = labels;
  const { run: runLabel, runShort, runIn, runPick, runNoRepo } = labels;
  const runRepoId = runScope?.repoId ?? null;
  const runSpans = runScope?.spans;
  const ref = useRef<HTMLDivElement>(null);

  // Coloured once per markup, not again on a theme switch: the spans carry references to the scheme
  // in force (`syntaxColour`), so a switch recolours every block already on screen through CSS alone.
  // Re-tokenizing them all was synchronous work in front of the switch's first frame, in every
  // bubble of every open chat (user, 2026-12-07: "no es fluido").
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || markup === null) return;
    // Fire-and-forget: Monaco is a 4.4 MB chunk, loaded on the first code block of the session, and
    // the text is already on screen and readable while it arrives. No cancellation to do — the
    // function walks whatever nodes are still there when it resolves, and an unmounted bubble's
    // query simply comes back empty. Idempotent through the `data-cf-hl` marker, which is what lets
    // the observer call it again: a block already coloured is skipped, not tokenized twice.
    const paint = () => void highlightCodeBlocks(host, activeScheme(useThemeStore.getState())).catch(() => {});
    paint();
    return onMarkupReplaced(host, paint);
  }, [markup]);

  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || markup === null) return;
    const frames: HTMLElement[] = [];
    const timers: number[] = [];
    /** The blocks this run has put a bar on, so a pass the observer starts skips them rather than
     *  rebuilding their bars — the only thing it is there for is a `<pre>` nobody has framed. */
    const framed = new WeakSet<Element>();

    const frameBlocks = () => {
      for (const pre of Array.from(host.querySelectorAll("pre"))) {
        if (framed.has(pre)) continue;
        framed.add(pre);
        frameBlock(pre);
      }
    };

    const frameBlock = (pre: HTMLPreElement) => {
      /*
       * The bar goes in a frame around the `<pre>`, never inside the `<pre>` itself.
       *
       * The `<pre>` is the horizontal scroll container (`.cf-markdown-preview pre` is
       * `overflow-x: auto`), so anything inside it scrolls away with a long line, and anything
       * inside it is *text* of it: selected along with the code by a drag, and read back by
       * `pre.textContent` — which is how copying a block once put a stray `⧉` on the clipboard.
       * The frame is the rounded, tinted box on screen; the `<pre>` in it is flat (`index.css`).
       *
       * Defensive about a frame already being there: the cleanup below unwraps every frame before
       * this runs again, but a second frame nested in the first would draw a box inside a box.
       */
      let frame = pre.parentElement;
      if (frame?.classList.contains("cf-chat-code")) {
        frame.querySelector(":scope > .cf-chat-code-bar")?.remove();
      } else {
        frame = document.createElement("div");
        frame.className = "cf-chat-code";
        pre.replaceWith(frame);
        frame.append(pre);
      }
      frames.push(frame);

      /**
       * The block's source, read from the `<code>` and **not** from the `<pre>`, which is the one
       * that would carry anything ever put inside it. The `<code>` holds the code and nothing else,
       * and still reads back the original source after highlighting, which replaces its children
       * with spans but changes no text.
       */
      const className = pre.querySelector("code")?.className ?? "";
      const language = languageOf(className);
      // `bodyForBlock` is what strips the naming line the system prompt asks the model for, and
      // only in the formats where that line is not valid syntax — see `lib/codeFileName`. Both
      // buttons read through it, so copying and saving can never produce two different files.
      const sourceOf = () =>
        bodyForBlock(language, (pre.querySelector("code") ?? pre).textContent ?? "");

      const bar = document.createElement("div");
      bar.className = "cf-chat-code-bar";
      // The label as the model wrote it. A bare fence gets an empty one, which still pushes the
      // buttons to the right — the bar is the same shape whether or not the block is named.
      const name = document.createElement("span");
      name.className = "cf-chat-code-lang";
      name.textContent = fenceLabelOf(className) ?? "";

      const copy = barButton(COPY_ICON, copyLabel, copyShort);
      /** Swaps the button between its resting face and "Copiado". */
      const showCopied = (done: boolean) => {
        copy.toggleAttribute("data-done", done);
        copy.replaceChildren(done ? icon(CHECK_ICON) : icon(COPY_ICON));
        const word = document.createElement("span");
        word.className = "cf-chat-code-btn-text";
        word.textContent = done ? copied : copyShort;
        copy.append(word);
      };
      copy.addEventListener("click", () => {
        // "Copiado" only once the clipboard said yes. The button this replaced flipped to ✓ before
        // the write had even been attempted, so a refused write looked exactly like a good one.
        navigator.clipboard.writeText(sourceOf()).then(
          () => {
            showCopied(true);
            timers.push(window.setTimeout(() => showCopied(false), 1500));
          },
          () => pushErrorToast(copyFailed),
        );
      });

      const save = barButton(DOWNLOAD_ICON, saveLabel);
      save.addEventListener("click", () => {
        const source = sourceOf();
        // Named from the raw text, saved from the stripped one: the naming line is the only place
        // the name exists, so reading it back out of a body it has already been removed from would
        // lose it exactly when it is most wanted.
        const raw = (pre.querySelector("code") ?? pre).textContent ?? "";
        const suggested = fileNameForBlock(language, raw, fileStem);
        // The extension the name ended up with, offered as the dialog's filter so the platform
        // does not append a second one. A `Dockerfile` has none and gets no filter rather than a
        // filter for the empty string.
        const dot = suggested.lastIndexOf(".");
        const extension = dot > 0 ? suggested.slice(dot + 1) : null;
        void (async () => {
          try {
            const path = await saveDialog({
              defaultPath: suggested,
              filters: extension
                ? [{ name: extension.toUpperCase(), extensions: [extension] }]
                : undefined,
            });
            if (!path) return;
            await writeFileBytes(path, new TextEncoder().encode(source));
          } catch (e) {
            // A refused directory, a full disk, a name the platform rejects. Saying so beats a
            // button that looks like it worked and left nothing behind.
            pushErrorToast(String(e));
          }
        })();
      });

      bar.append(name);
      // To the editor, where the chat has one: at the caret, or as a file — whose path the block's
      // naming line gives when it gives one (`// src/app.ts`). Read from the raw text, like Save.
      if (target) {
        const insert = barButton(INSERT_ICON, insertLabel);
        insert.addEventListener("click", () => target.insert(sourceOf()));
        const apply = barButton(APPLY_ICON, applyLabel);
        apply.addEventListener("click", () =>
          target.apply(sourceOf(), pathFromFirstLine((pre.querySelector("code") ?? pre).textContent ?? "")),
        );
        bar.append(insert, apply);
      }
      bar.append(save, copy);
      // ▶ on a shell block: typed into the terminal of the repository it belongs to and run there,
      // in the dock, where the user sees it — see `lib/chatCodeRun`.
      const fence = fenceLabelOf(className);
      if (fence && isRunnableFence(fence) && runScope) {
        const repos = runCandidates({ repoId: runRepoId, spans: runSpans });
        const raw = (pre.querySelector("code") ?? pre).textContent ?? "";
        const commands = commandsOf(fence, raw);
        const chosen = pickRunRepo(repos, commands, textBefore(frame, host), runRepoId);
        const chosenRepo = repos.find((repo) => repo.id === chosen) ?? null;
        const run = barButton(PLAY_ICON, chosenRepo ? runIn.replace("{repo}", chosenRepo.name) : runLabel, runShort);
        run.classList.add("cf-chat-code-run");
        const runThere = (repo: RunRepo) =>
          void useTerminalStore
            .getState()
            .sendText(repo.id, repo.path, commands)
            .catch((e: unknown) => pushErrorToast(String(e)));
        run.addEventListener("click", () => {
          if (!commands) return;
          // Read again on the click: the workspace may have gained a repository since the bar drew.
          const now = runCandidates({ repoId: runRepoId, spans: runSpans });
          const repo = now.find((candidate) => candidate.id === chosen);
          if (repo) runThere(repo);
          else if (now.length > 0) openRunPicker(run, runPick, now, runThere);
          else pushErrorToast(runNoRepo);
        });
        bar.insertBefore(run, name.nextSibling);
      }
      frame.prepend(bar);
    };

    frameBlocks();
    const stopWatching = onMarkupReplaced(host, frameBlocks);
    return () => {
      stopWatching();
      timers.forEach((timer) => window.clearTimeout(timer));
      // Unwrapped, bar and all, so the next run starts from the markup React put there. `replaceWith`
      // on a node React has already discarded has no parent and does nothing, which is the common
      // case: a new `markup` rewrites this subtree wholesale.
      frames.forEach((frame) => {
        frame.querySelector(":scope > .cf-chat-code-bar")?.remove();
        const pre = frame.querySelector(":scope > pre");
        if (pre) frame.replaceWith(pre);
      });
    };
  }, [markup, copyLabel, copyShort, copied, copyFailed, saveLabel, fileStem, insertLabel, applyLabel, target, runLabel, runShort, runIn, runPick, runNoRepo, runRepoId, runSpans, !!runScope]);
  return ref;
}

/**
 * Calls `redraw` whenever the host's own children are replaced, and returns the way to stop.
 *
 * `childList` on the host and nothing deeper, which is all the question needs: React writing new
 * markup replaces the host's children, so it is always a change at this level, wherever in the
 * answer the code blocks sit. The colours a pass paints live a level down, inside each `<code>`,
 * and are never heard. The frame wrapped around a top-level `<pre>` *is* a change here, so every
 * pass that frames something is followed by one more — which finds every block already done and
 * changes nothing, so it settles after a single round rather than feeding itself.
 */
function onMarkupReplaced(host: HTMLElement, redraw: () => void): () => void {
  const observer = new MutationObserver(redraw);
  observer.observe(host, { childList: true });
  // `disconnect` also drops records already queued and not yet delivered, which is what makes
  // calling this from a layout effect's cleanup mean "never for markup this pass did not draw".
  return () => observer.disconnect();
}

/**
 * One muted 10px line under a turn: when it happened and, for an answer, what produced it.
 *
 * Deliberately a single row rather than a chip or a header. The process log sitting right above it
 * is already a box, and this is reference information you go looking for ("which model wrote
 * this?"), not something the transcript should be announcing. Only the time is shown; the day is
 * carried by the divider between days, and the full date is on hover.
 */
/** One fact in the stamp row. `lazy` ones — the CLI's version, the tokens and the cost — show only
 *  while the turn is hovered or focused: they are for whoever is checking, and at rest they made the
 *  line under every answer read like a log entry (user ask, 2026-11-23). */
type StampPart = { node: ReactNode; lazy?: boolean };

function ChatStamp({
  message,
  detail,
  sources,
  drewOn = 0,
  sourcesOpen,
  onToggleSources,
}: {
  message: ChatBubbleMessage;
  detail: ChatStampDetail;
  sources?: ContextSource[] | null;
  /** Files read and calls consulted, counted with the context into «N fuentes». */
  drewOn?: number;
  sourcesOpen?: boolean;
  onToggleSources?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const when = parseStamp(message.createdAt);
  const accountNameOf = useAccountName();
  const accountsOfProvider = useProviderAccounts(message.provider);

  const parts: StampPart[] = [];
  const lazy: StampPart[] = [];
  if (message.role === "assistant") {
    // A turn with a trace or reasoning already says how long it took, in its "Thought for…" line.
    const saysDuration = (message.trace?.length ?? 0) > 0 || !!message.thinking?.trim() || !!message.traceId;
    if (detail === "full" && message.responseTimeMs !== undefined && !saysDuration) {
      parts.push({ node: `⏱ ${formatResponseTime(message.responseTimeMs)}` });
    }
    // The engine's own mark before its name — the one the providers list and the model picker
    // draw — so "which engine wrote this?" is answered at a glance, not by reading the line.
    if (message.provider) {
      parts.push({
        node: (
          <span className="inline-flex items-center gap-1">
            <ProviderGlyph providerId={message.provider} size={11} />
            {providerDisplayLabel(message.provider, t)}
          </span>
        ),
      });
    }
    // An empty provider still yields the raw model id, which is the honest answer for a turn
    // recorded before the provider was tracked.
    if (message.model) parts.push({ node: modelDisplayLabel(message.provider ?? "", message.model, t) });
    // Which account, once there is more than the CLI's own to tell apart («Personal», «Trabajo»).
    if (message.provider && message.accountId !== undefined && accountsOfProvider.length > 0) {
      parts.push({ node: accountNameOf(message.provider, message.accountId) });
    }
    if (detail === "full" && message.engineVersion) lazy.push({ node: `v${message.engineVersion}`, lazy: true });
    // ↑ the input this turn added (fresh input and what was written to the cache), ↓ what came back;
    // the cost only when the CLI put a number on it. Cache *reads* stay out of the figure and in the
    // tooltip: the CLI reports the turn's bill, which re-reads the whole conversation from cache on
    // every tool step, so counting them made the number swing with how many tools a turn used
    // (156k on one answer, 1.2M on the next) rather than with anything the user did.
    if (detail === "full" && message.usage) {
      const u = message.usage;
      const fresh = u.input_tokens + u.cache_write_tokens;
      if (fresh + u.cache_read_tokens + u.output_tokens > 0 || u.cost_usd !== null) {
        lazy.push({
          lazy: true,
          node: (
            <span
              title={t("chat.usageTooltip", {
                fresh: compactTokens(fresh),
                cached: compactTokens(u.cache_read_tokens),
                output: compactTokens(u.output_tokens),
              })}
            >
              ↑{compactTokens(fresh)} ↓{compactTokens(u.output_tokens)}
              {u.cost_usd !== null && ` · ${formatCost(u.cost_usd)}`}
            </span>
          ),
        });
      }
    }
  }
  // The engine summarised its own session in this turn: at rest, not on hover — it is why the meter
  // just dropped, and why the model may no longer recall the detail of the turns above.
  if (message.role === "assistant" && message.engineCompaction) {
    const compaction = message.engineCompaction;
    const figures = compactionFigures(compaction);
    const auto = compaction.trigger === "auto";
    parts.push({
      node: (
        <span className="inline-flex items-center gap-1" title={t(auto ? "chat.engineCompactedAutoHint" : "chat.engineCompactedHint")}>
          <FoldVertical size={11} />
          {t(auto ? "chat.engineCompactedAuto" : "chat.engineCompacted")}
          {figures && ` · ${figures}`}
        </span>
      ),
    });
  }
  if (when) parts.push({ node: when.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) });
  // What went in with the question, as one more fact of the turn and in the same voice as the rest
  // of the line — a bordered chip here stood apart from the plain text around it. A click opens
  // the sources themselves under the row.
  if (onToggleSources && ((sources && sources.length > 0) || drewOn > 0)) {
    const attached = (sources ?? []).filter((source) => source.kind !== "withheld").length + drewOn;
    const label =
      attached === 0 ? t("context.noneShort") : attached === 1 ? t("context.sourcesOne") : t("context.sourcesMany", { n: attached });
    parts.push({
      node: (
        <button
          type="button"
          onClick={onToggleSources}
          aria-expanded={sourcesOpen}
          title={t("turnSources.title")}
          className="-mx-0.5 inline-flex items-center gap-0.5 rounded px-0.5 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        >
          {label}
          <ChevronDown size={10} className={`shrink-0 transition-transform ${sourcesOpen ? "rotate-180" : ""}`} />
        </button>
      ),
    });
  }
  const all = [...parts, ...lazy];
  if (all.length === 0) return null;

  return (
    <div
      title={when?.toLocaleString(locale)}
      className="flex min-w-0 flex-wrap items-center px-0.5 text-[10.5px] leading-tight text-[var(--cf-text-muted)]"
    >
      {/* Each part at rest keeps its separator *after* it, so a narrow panel breaks the line after a
          dot rather than opening the next line with one. The hover-only ones carry theirs *before*
          them instead: a dot left trailing at rest would point at nothing. */}
      {all.map((part, index) => (
        <span
          key={index}
          className={`inline-flex items-center whitespace-nowrap ${
            part.lazy ? "opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100" : ""
          }`}
        >
          {part.lazy && <span className="px-1">·</span>}
          {part.node}
          {!part.lazy && index < parts.length - 1 && <span className="px-1">·</span>}
        </span>
      ))}
    </div>
  );
}

/** The date to announce before `message`, or `null` when it falls on the same day as the one before
 *  it. Carrying the day here keeps every per-message stamp down to a bare time. Exported because
 *  all three transcripts draw the same divider. */
export function dayDivider(
  message: ChatBubbleMessage,
  previous: ChatBubbleMessage | undefined,
  locale: string,
): string | null {
  const when = parseStamp(message.createdAt);
  if (!when) return null;
  const before = parseStamp(previous?.createdAt);
  if (before && before.toDateString() === when.toDateString()) return null;
  return when.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
}

/**
 * What hovering a file that is not an image shows — an image shows itself (`ImageChipHover`): its
 * icon and name, and under them the folder it was attached from, so two files of one name are told
 * apart and you know which copy the model read.
 */
function FileHover({ file, children }: { file: { name: string; path: string }; children: ReactNode }) {
  const cut = Math.max(file.path.lastIndexOf("/"), file.path.lastIndexOf("\\"));
  const folder = cut > 0 ? file.path.slice(0, cut) : file.path;
  return (
    <Tooltip
      label={file.name}
      description={<span className="break-all font-mono text-[10.5px]">{folder}</span>}
      leading={<FileText size={12} className="shrink-0" />}
    >
      {children}
    </Tooltip>
  );
}

/**
 * The files sent with a message that its text does not already point at. A file whose `[[n]]` is
 * in the text is drawn there, with its name and preview on hover, and a chip above saying the same
 * again was redundant (user report, 2026-12-07). What is left — a message from before the markers,
 * or a file whose marker was taken out — still gets its chip, so no file goes unseen.
 */
function SentFileChips({ files, text }: { files: readonly { name: string; path: string; isImage: boolean }[]; text: string }) {
  const inText = markersIn(text);
  const unmarked = files.map((file, index) => ({ file, n: index + 1 })).filter(({ n }) => !inText.has(n));
  if (unmarked.length === 0) return null;
  // A command's output (`!pnpm test`) reads as its run: what ran, how it ended, what it printed.
  const runs = unmarked.filter(({ file }) => isOutputFile(file.name));
  const rest = unmarked.filter(({ file }) => !isOutputFile(file.name));
  if (runs.length > 0) {
    return (
      <span className="mb-1.5 flex flex-col gap-1.5 whitespace-normal">
        {runs.map(({ file }) => (
          <CommandRunCard key={file.path} name={file.name} path={file.path} />
        ))}
        {rest.length > 0 && <SentFileChips files={rest.map(({ file }) => file)} text="" />}
      </span>
    );
  }
  const chip = "flex min-w-0 max-w-full items-center gap-1 rounded border border-[var(--cf-border)] bg-[var(--cf-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--cf-text-muted)]";
  // The number only when some file is in the text: then it says which ones these are.
  const numbered = unmarked.length < files.length;
  return (
    <span className="mb-1 flex flex-wrap gap-1 whitespace-normal">
      {unmarked.map(({ file, n }) =>
        file.isImage ? (
          <ImageChipHover key={file.path} path={file.path} name={file.name} className={chip}>
            {numbered && <AttachmentNumber n={n} />}
            <ImageIcon size={11} className="shrink-0" />
            <span className="truncate">{file.name}</span>
          </ImageChipHover>
        ) : (
          <FileHover key={file.path} file={file}>
            <span className={chip}>
              {numbered && <AttachmentNumber n={n} />}
              <FileText size={11} className="shrink-0" />
              <span className="truncate">{file.name}</span>
            </span>
          </FileHover>
        ),
      )}
    </span>
  );
}

/**
 * A question's text with each `[[n]]` of its files (`lib/attachmentMarkers`) drawn as the file's
 * number, in line with the words: its name on hover, and an image's preview. A number with no file
 * behind it stays text.
 */
export function withAttachmentRefs(text: string, files: readonly { name: string; path: string; isImage: boolean }[]): ReactNode {
  const parts = text.split(/(\[\[\d+\]\])/);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    const n = /^\[\[(\d+)\]\]$/.exec(part)?.[1];
    const file = n ? files[Number(n) - 1] : undefined;
    if (!file) return part;
    const pill = "mx-px inline-flex h-4 min-w-4 cursor-pointer items-center justify-center relative -top-px rounded bg-[color-mix(in_oklab,var(--cf-accent)_18%,transparent)] px-1 align-middle font-mono text-[10px] font-semibold text-[var(--cf-accent)]";
    return file.isImage ? (
      <ImageChipHover key={index} path={file.path} name={file.name} className={pill}>
        {n}
      </ImageChipHover>
    ) : (
      <FileHover key={index} file={file}>
        <span className={pill}>{n}</span>
      </FileHover>
    );
  });
}
