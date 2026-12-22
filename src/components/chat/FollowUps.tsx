import { useMemo } from "react";
import { clock } from "../../lib/backgroundTasks";
import { parseClaudeError } from "../../lib/claudeError";
import { renderChatMarkdown } from "../../lib/chatMarkdown";
import { stoppedNames, type FollowUpPart } from "../../lib/followUps";
import { useT } from "../../state/languageStore";
import { AiErrorBanner } from "../ai/AiErrorBanner";
import { buttonClass } from "../common/Button";
import { TaskMark } from "./BackgroundDock";

type Told = Exclude<FollowUpPart, { kind: "answer" } | { kind: "user" }>;

/**
 * What happened in a chat between two answers, that nobody said: a process that ended, or how the
 * wait for them was cut short. The buttons only write the next message — sending it is the user's.
 */
export function FollowUpNote({ part, reading, onDraft }: { part: Told; reading: boolean; onDraft?: (text: string) => void }) {
  const t = useT();
  const gutter = reading ? "ml-11" : "ml-8";
  const size = reading ? "text-[13px]" : "text-[11.5px]";
  const html = useMemo(() => (part.kind === "limit" || part.kind === "stopped" ? { __html: renderChatMarkdown(part.text) } : null), [part]);

  if (part.kind === "task") {
    return (
      <div className={`cf-fade-in flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-[var(--cf-text-muted)] ${gutter} ${size}`}>
        <TaskMark status={part.status} />
        <span className="min-w-0 wrap-anywhere">{t("ai.bg.taskEnded", { name: part.label, status: t(`ai.bg.status.${part.status}` as const) })}</span>
        {part.seconds > 0 && <span className="font-mono text-[11px] tabular-nums text-[var(--cf-text-faint)]">{clock(part.seconds)}</span>}
        {part.status === "failed" && onDraft && (
          <button type="button" onClick={() => onDraft(t("ai.bg.fixDraft", { name: part.label }))} className={buttonClass({ variant: "secondary", size: "sm" })}>
            {t("ai.bg.fix")}
          </button>
        )}
      </div>
    );
  }
  if (part.kind === "failed") {
    return (
      <div className={`space-y-1 ${gutter}`}>
        <p className={`text-[var(--cf-text-muted)] ${size}`}>{t("ai.bg.laterFailed")}</p>
        <AiErrorBanner error={parseClaudeError(part.text)} compact />
      </div>
    );
  }
  const names = part.kind === "limit" ? stoppedNames(part.text) : [];
  return (
    <div className={`cf-fade-in space-y-2 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2 ${gutter} ${size}`}>
      {part.kind === "limit" && <p className="font-semibold text-[var(--cf-text)]">{t("ai.bg.limitReached")}</p>}
      {html && <div className={`cf-markdown-preview select-text wrap-anywhere text-[var(--cf-text-muted)] ${reading ? "" : "cf-markdown-chat"}`} dangerouslySetInnerHTML={html} />}
      {names.length > 0 && onDraft && (
        <button
          type="button"
          onClick={() => onDraft(t("ai.bg.rerunDraft", { names: names.map((name) => `«${name}»`).join(", ") }))}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("ai.bg.rerun")}
        </button>
      )}
    </div>
  );
}

