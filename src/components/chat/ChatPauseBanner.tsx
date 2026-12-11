import { useEffect } from "react";
import { Pause, Undo2, X } from "lucide-react";
import type { ChatPause } from "../../lib/tauri/chatCommands";
import { pauseResumeAt } from "../../lib/chatPause";
import { formatResetAt, useQuotaStore } from "../../state/quotaStore";
import { useT } from "../../state/languageStore";
import { guardModelLabel, isGuardProvider, isHeavyModel, useSessionGuardStore } from "../../state/sessionGuardStore";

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
  model,
  accountId,
  onContinue,
  onContinueWith,
  onArm,
  onDismiss,
}: {
  pause: ChatPause;
  provider: string;
  /** The model the paused turn ran on — what a session-limit pause offers to step down from. */
  model?: string | null;
  accountId: string | null | undefined;
  onContinue: () => void;
  /** Carries on with another model of the same provider and account (the lighter one a
   *  session-limit pause proposes). Without it that pause offers only to carry on as it was. */
  onContinueWith?: (model: string) => void;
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

  // «Pausar antes de agotar la sesión» (`session_guard.rs`): the app paused a heavy model at the
  // session threshold. Shorter than a pause the user asked for — a title, a line and three choices
  // (user, 2026-12-11): the lighter model, the same one, or waiting for the reset. No «Descartar»
  // (writing a message does the same) and no settings link (that lives in the limits panel).
  const guardTarget = useSessionGuardStore((s) => (isGuardProvider(provider) ? s.settings[provider].target : null));
  const guardLoaded = useSessionGuardStore((s) => s.loaded);
  useEffect(() => {
    if (!guardLoaded) void useSessionGuardStore.getState().load();
  }, [guardLoaded]);
  // Only heavy turns are paused this way, so a conversation on the provider's default model (no
  // model named) was on a heavy one too; one moved to a lighter model since gets the plain banner.
  if (pause.limit && guardTarget && onContinueWith && (!model || isHeavyModel(provider, model))) {
    const light = guardModelLabel(provider, guardTarget);
    const heavy = model ? guardModelLabel(provider, model) : t("sessionGuard.currentModel");
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-[color-mix(in_oklab,var(--cf-warning)_45%,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-warning)_8%,var(--cf-surface-raised))] px-3 py-2.5 text-[12px]">
        <div className="flex items-start gap-2.5">
          <Pause size={14} className="mt-0.5 shrink-0 text-[var(--cf-warning)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-[var(--cf-text)]">{t("sessionGuard.pausedTitle", { percent: Math.round(pause.limit) })}</div>
            <div className="text-[var(--cf-text-muted)]">{t("sessionGuard.pausedBody", { model: light })}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pl-[24px]">
          <button
            type="button"
            onClick={() => onContinueWith(guardTarget)}
            className="shrink-0 rounded-md bg-[var(--cf-accent-fill)] px-3 py-1 font-medium text-[var(--cf-on-accent)] transition-colors hover:bg-[color-mix(in_oklab,var(--cf-accent-fill)_86%,var(--cf-text))]"
          >
            {t("sessionGuard.continueWith", { model: light })}
          </button>
          <button
            type="button"
            onClick={onContinue}
            className="shrink-0 rounded-md bg-[var(--cf-press)] px-3 py-1 text-[var(--cf-text)] transition-colors hover:bg-[var(--cf-hover)]"
          >
            {t("sessionGuard.keepGoing", { model: heavy })}
          </button>
          {resumeAt && when && (
            <button
              type="button"
              onClick={() => void onArm(armed ? 0 : resumeAt).catch(() => {})}
              title={armed ? t("sessionGuard.waitingHint") : t("sessionGuard.waitHint", { when: whenText ?? when.text })}
              className="shrink-0 rounded-md px-2 py-1 text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
            >
              {/* «Esperar a las 13:40» today; the day said too when the reset is later. */}
              {armed
                ? t("sessionGuard.waiting", { when: whenText ?? when.text })
                : when.day === "today"
                  ? t("sessionGuard.wait", { time: when.text })
                  : t("sessionGuard.waitUntil", { when: whenText ?? when.text })}
            </button>
          )}
        </div>
      </div>
    );
  }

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

/**
 * Over the composer after a session-limit pause was carried on with the lighter model: which model
 * this conversation is on now and why, with the way back to the heavy one (user, 2026-12-11). Gone
 * once the conversation is on the heavy model again, by this or by the model picker.
 */
export function SessionGuardSwitchNote({
  provider,
  model,
  heavy,
  onRevert,
  onDismiss,
}: {
  provider: string;
  model: string | null | undefined;
  heavy: string;
  onRevert: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  if (!model || isHeavyModel(provider, model)) return null;
  return (
    <p className="flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--cf-text-muted)]">
      <span className="min-w-0 truncate">{t("sessionGuard.switchedNote", { model: guardModelLabel(provider, model) })}</span>
      <button type="button" onClick={onRevert} className="flex shrink-0 items-center gap-1 text-[var(--cf-accent)] hover:underline">
        <Undo2 size={11} aria-hidden="true" />
        {t("sessionGuard.revert", { model: guardModelLabel(provider, heavy) })}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("sessionGuard.dismissNote")}
        title={t("sessionGuard.dismissNote")}
        className="ml-auto shrink-0 rounded p-0.5 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
      >
        <X size={11} />
      </button>
    </p>
  );
}
