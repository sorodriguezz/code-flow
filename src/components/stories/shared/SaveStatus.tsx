import { Check, CircleAlert, Loader2 } from "lucide-react";
import { useT } from "../../../state/languageStore";

export type SaveState = "saved" | "saving" | "error";

/** Whether what is on screen is on disk. The same words in sets, reviews and documents. */
export function SaveStatus({ state, onRetry }: { state: SaveState; onRetry?: () => void }) {
  const t = useT();
  if (state === "error") {
    return (
      <span role="alert" className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-[var(--cf-danger)]">
        <CircleAlert size={12} className="shrink-0" />
        {t("spec.saveFailed")}
        {onRetry && (
          <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2">
            {t("spec.retry")}
          </button>
        )}
      </span>
    );
  }
  return (
    <span role="status" className="flex shrink-0 items-center gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
      {state === "saving" ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
      {/* The word goes in a narrow panel; the mark says it by itself. */}
      <span className="sr-only fit-md:not-sr-only">{t(state === "saving" ? "spec.saving" : "spec.saved")}</span>
    </span>
  );
}
