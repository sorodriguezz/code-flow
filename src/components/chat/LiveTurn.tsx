import { useMemo } from "react";
import { splitFollowUps, splitWriting } from "../../lib/followUps";
import { useAiRunStore, type AiRunLine } from "../../state/aiRunStore";
import { AiRunLog } from "../ai/AiRunLog";
import { ChatMessageBubble, type ChatBubbleActions, type ChatBubbleVariant, type CodeBlockTarget } from "./ChatMessageBubble";

const PENDING_SHELL = { role: "assistant" as const, content: "" };
const NO_LINES: AiRunLine[] = [];

/**
 * A chat's turn in flight. While it works it is the run card with the answer being written in it.
 * Once it answered and only the processes it left in the background go on, it reads as a finished
 * turn — they are followed over the composer (`BackgroundDock`) — and what comes after (a message
 * of the user's, a process that ended, the report) is added under it, each as its own message.
 */
export function LiveTurn({
  runId,
  startedAt,
  text,
  thinking,
  variant = "panel",
  question,
  onRetry,
  onDraft,
  codeTarget,
  provider,
}: {
  runId: string | undefined;
  startedAt?: number | null;
  text: string;
  thinking?: string;
  variant?: ChatBubbleVariant;
  /** The question as stored, with the messages the model read meanwhile. */
  question?: string;
  onRetry?: () => void;
  onDraft?: (text: string) => void;
  codeTarget?: CodeBlockTarget;
  provider?: string;
}) {
  const background = useAiRunStore((s) => (runId ? s.backgroundByRun[runId] : undefined));
  const followed = background?.followed ?? false;
  const settled = background?.settled ?? false;
  const answers = background?.answers ?? 0;
  const answeredAt = background?.answeredAt ?? null;
  const turnAt = background?.turnAt ?? null;
  // Only while a later turn runs: the first one's steps are folded into its answer by then.
  const lines = useAiRunStore((s) => (runId && followed && !settled ? s.linesByRun[runId] : undefined));

  const pieces = useMemo(() => {
    if (settled) return { said: text, writing: "" };
    // A turn that began and has not spoken leaves every answer so far whole.
    const said = 1 + splitFollowUps(text).parts.filter((part) => part.kind === "answer").length;
    return said <= answers ? { said: text, writing: "" } : splitWriting(text);
  }, [text, settled, answers]);

  const actions = useMemo<ChatBubbleActions>(() => ({ onDraft }), [onDraft]);
  const trace = useMemo(
    () => (runId && answeredAt !== null ? (useAiRunStore.getState().linesByRun[runId] ?? NO_LINES).filter((line) => (line.at ?? 0) <= answeredAt) : undefined),
    [runId, answeredAt],
  );
  const message = useMemo(
    () => ({
      role: "assistant" as const,
      content: pieces.said,
      provider,
      trace,
      thinking: thinking || undefined,
      responseTimeMs: answeredAt !== null && startedAt ? answeredAt - startedAt : undefined,
    }),
    [pieces.said, provider, trace, thinking, answeredAt, startedAt],
  );
  const recent = useMemo(() => (lines && turnAt !== null ? lines.filter((line) => (line.at ?? 0) >= turnAt) : NO_LINES), [lines, turnAt]);

  if (!followed) {
    return (
      <AiRunLog density={variant} runId={runId} running startedAt={startedAt} thinking={thinking} answering={!!text} showStop={false} onRetry={onRetry} processesDocked>
        {text && <ChatMessageBubble message={PENDING_SHELL} variant={variant} streamText={text} codeTarget={codeTarget} />}
      </AiRunLog>
    );
  }
  return (
    <div className={variant === "reading" ? "space-y-5" : "space-y-3"}>
      {pieces.said && <ChatMessageBubble message={message} variant={variant} question={question} actions={actions} codeTarget={codeTarget} />}
      {!settled && (
        <AiRunLog density={variant} runId={runId} lines={recent} running startedAt={turnAt} answering={!!pieces.writing} showStop={false} onRetry={onRetry} processesDocked>
          {pieces.writing && <ChatMessageBubble message={PENDING_SHELL} variant={variant} streamText={pieces.writing} />}
        </AiRunLog>
      )}
    </div>
  );
}
