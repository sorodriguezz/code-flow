import type { ReactNode } from "react";
import { Hand, X } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { useT } from "../../../state/languageStore";

export interface StripAction {
  label: string;
  run: () => void;
  primary?: boolean;
  title?: string;
  disabled?: boolean;
}

/** «Te toca a ti»: the one thing this chat is waiting on the user for, over the box, with what
 *  answers it. One at a time — the most pressing (`useChatIteration`) — and never while a turn runs. */
export function YourTurnStrip({ text, note, actions, onHide }: { text: string; note?: ReactNode; actions: readonly StripAction[]; onHide: () => void }) {
  const t = useT();
  return (
    <div role="status" className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-[var(--cf-accent-soft)] px-2.5 py-1.5 text-[12px] text-[var(--cf-text)]">
      <Hand size={12} className="shrink-0 text-[var(--cf-accent)]" />
      <span className="min-w-0 flex-1 basis-40 leading-snug">
        <b className="font-semibold">{t("iterate.strip.title")}</b> · {text}
        {note && <span className="block text-[11px] text-[var(--cf-text-muted)]">{note}</span>}
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        {actions.map((action) => (
          <button key={action.label} type="button" title={action.title} disabled={action.disabled} onClick={action.run} className={buttonClass({ variant: action.primary ? "primary" : "secondary", size: "sm" })}>
            {action.label}
          </button>
        ))}
        <button type="button" onClick={onHide} title={t("iterate.strip.hide")} aria-label={t("iterate.strip.hide")} className="flex h-6 w-5 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]">
          <X size={11} />
        </button>
      </span>
    </div>
  );
}
