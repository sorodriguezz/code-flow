import { useEffect } from "react";
import { Pause } from "lucide-react";
import type { ChatPause } from "../../lib/tauri/chatCommands";
import { pauseResumeAt } from "../../lib/chatPause";
import { formatResetAt, useQuotaStore } from "../../state/quotaStore";
import { useT } from "../../state/languageStore";

/**
 * A paused chat, over its composer — the chat workspace's and a repository assistant's alike, each
 * handing in its own store's actions: when it was paused, what was left half done, «Continuar», and
 * «Continuar sola cuando se reinicie el límite» — offered only when the limit's reset is known
 * (`pauseResumeAt`), since an automatic turn at a guessed hour is the one thing a pause must not do.
 * Writing in the composer instead is fine too: the next turn, whatever it says, is the one told it
 * was paused (`chat_pause.rs`).
 */
export function ChatPauseBanner({
  pause,
  provider,
  accountId,
  onContinue,
  onArm,
  onDismiss,
}: {
  pause: ChatPause;
  provider: string;
  accountId: string | null | undefined;
  onContinue: () => void;
  /** When to carry on by itself (ms since the epoch), or `0` for never. */
  onArm: (resumeAt: number) => Promise<void>;
  onDismiss: () => Promise<void>;
}) {
  const t = useT();
  const providers = useQuotaStore((s) => s.providers);
  // The rings' own reading: kept fresh while the banner is up, so the reset offered is today's.
  useEffect(() => useQuotaStore.getState().watch(), []);

  const armed = pause.resumeAt > 0;
  const resumeAt = armed ? pause.resumeAt : pauseResumeAt(providers, provider, accountId);
  const when = resumeAt ? formatResetAt(new Date(resumeAt).toISOString()) : null;
  const whenText = when
    ? when.day === "today"
      ? t("chat.pause.today", { time: when.text })
      : when.day === "tomorrow"
        ? t("chat.pause.tomorrow", { time: when.text })
        : when.text
    : null;
  const pausedAt = new Date(pause.at);
  const since = Number.isNaN(pausedAt.getTime())
    ? ""
    : pausedAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const pending = pause.pending.length;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-[color-mix(in_oklab,var(--cf-warning)_45%,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-warning)_8%,var(--cf-surface-raised))] px-3 py-2.5 text-[12px]">
      <div className="flex items-center gap-2.5">
        <Pause size={14} className="shrink-0 text-[var(--cf-warning)]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-[var(--cf-text)]">{t("chat.pause.title", { time: since })}</div>
          <div className="text-[var(--cf-text-muted)]">
            {pending > 0 ? t("chat.pause.pending", { n: pending }) : t("chat.pause.nothingPending")}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void onDismiss().catch(() => {})}
          title={t("chat.pause.dismissHint")}
          className="shrink-0 rounded-md px-2 py-1 text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
        >
          {t("chat.pause.dismiss")}
        </button>
        <button
          type="button"
          onClick={onContinue}
          className="shrink-0 rounded-md bg-[var(--cf-accent-fill)] px-3 py-1 font-medium text-[var(--cf-on-accent)] transition-colors hover:bg-[color-mix(in_oklab,var(--cf-accent-fill)_86%,var(--cf-text))]"
        >
          {t("chat.pause.continue")}
        </button>
      </div>
      {resumeAt && whenText && (
        <label className="flex cursor-pointer items-center gap-2 text-[var(--cf-text)]">
          <input
            type="checkbox"
            checked={armed}
            onChange={(e) => void onArm(e.target.checked ? resumeAt : 0).catch(() => {})}
          />
          {t("chat.pause.auto", { when: whenText })}
        </label>
      )}
    </div>
  );
}
