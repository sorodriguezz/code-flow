import { CornerDownLeft, Copy, MessageCircleMore, Square, X, Loader2 } from "lucide-react";
import { Markdown } from "../common/Markdown";
import { useChatBtwStore, type BtwEntry } from "../../state/chatBtwStore";
import { useT } from "../../state/languageStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";

const NONE: BtwEntry[] = [];

/**
 * `/btw` answers, above the composer: the side question, its answer as it arrives, and what can be
 * done with it — copy it, put it in the box to bring it into the conversation, or close it. Neither
 * is part of the conversation until the user does the second.
 */
export function BtwCards({ tabKey, onUse }: { tabKey: string; onUse: (text: string) => void }) {
  const entries = useChatBtwStore((s) => s.byTab[tabKey] ?? NONE);
  const t = useT();
  if (entries.length === 0) return null;
  const { stop, dismiss } = useChatBtwStore.getState();
  return (
    <div className="mb-1.5 flex max-h-[45vh] flex-col gap-1 overflow-y-auto">
      {entries.map((entry) => (
        <div
          key={entry.id}
          className="rounded-lg border border-dashed border-[color-mix(in_oklab,var(--cf-accent)_40%,var(--cf-border))] bg-[var(--cf-surface-raised)] px-2.5 py-1.5 text-[12px]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <MessageCircleMore size={12} className="shrink-0 text-[var(--cf-accent)]" />
            <span className="shrink-0 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("chat.btw.label")}</span>
            <span className="min-w-0 flex-1 truncate text-[var(--cf-text)]" title={entry.question}>
              {entry.question}
            </span>
            {entry.status === "running" && (
              <button type="button" onClick={() => stop(tabKey, entry.id)} title={t("chat.btw.stop")} className="shrink-0 rounded p-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
                <Square size={11} />
              </button>
            )}
            {entry.status === "done" && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(entry.answer)
                      .then(() => useToastStore.getState().pushToast(t("common.copied"), "success"))
                      .catch((e: unknown) => pushErrorToast(String(e)))
                  }
                  title={t("chat.btw.copy")}
                  className="shrink-0 rounded p-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                >
                  <Copy size={11} />
                </button>
                <button
                  type="button"
                  onClick={() => onUse(t("chat.btw.useText", { question: entry.question, answer: entry.answer }))}
                  title={t("chat.btw.use")}
                  className="shrink-0 rounded p-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                >
                  <CornerDownLeft size={11} />
                </button>
              </>
            )}
            <button type="button" onClick={() => dismiss(tabKey, entry.id)} title={t("chat.btw.close")} className="shrink-0 rounded p-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
              <X size={11} />
            </button>
          </div>
          <div className="mt-1 pl-[18px]">
            {entry.status === "running" && <Loader2 size={12} className="shrink-0 animate-spin" aria-label={t("chat.btw.thinking")} />}
            {entry.status === "done" && <Markdown source={entry.answer} className="cf-markdown-preview text-[12px]" />}
            {entry.status === "failed" && <p className="text-[11.5px] text-[var(--cf-danger)]">{entry.answer}</p>}
            {entry.status === "stopped" && <p className="text-[11.5px] text-[var(--cf-text-muted)]">{t("chat.btw.stopped")}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}
