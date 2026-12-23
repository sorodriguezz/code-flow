import { useState } from "react";
import { CircleAlert, RefreshCw } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { useT } from "../../../state/languageStore";

/** Something that is stored did not load: what, why, and trying again. */
export function LoadFailed({ title, detail, onRetry }: { title: string; detail?: string; onRetry: () => Promise<unknown> | void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="m-2 space-y-2 rounded-lg border border-[color-mix(in_oklab,var(--cf-danger)_35%,transparent)] px-3 py-2.5 text-[12px]">
      <p className="flex items-start gap-1.5 font-medium text-[var(--cf-text)]">
        <CircleAlert size={13} className="mt-[2px] shrink-0 text-[var(--cf-danger)]" />
        {title}
      </p>
      {detail && <p className="break-words text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{detail}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void Promise.resolve(onRetry()).finally(() => setBusy(false));
        }}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
        {t("spec.retry")}
      </button>
    </div>
  );
}
