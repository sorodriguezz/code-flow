import { Loader2, Square } from "lucide-react";
import { buttonClass } from "../common/Button";
import { useApiModalStore } from "../../state/apiModalStore";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { useT } from "../../state/languageStore";
import { itemFailed, showCollectionRun, stopCollectionRun, useCollectionRunStore } from "./collectionRun";

/** A collection run going on with its window closed: how far it is, and the way back to it. */
export function RunBar() {
  const t = useT();
  const running = useApiRuntimeStore((s) => s.runnerRunning);
  const name = useCollectionRunStore((s) => s.collectionName);
  const progress = useCollectionRunStore((s) => s.progress);
  const failed = useCollectionRunStore((s) => s.report?.items.filter(itemFailed).length ?? 0);
  const onScreen = useApiModalStore((s) => s.modal?.kind === "runner");
  if (!running || onScreen) return null;
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-t border-[var(--cf-border)] bg-[var(--cf-accent-soft)] pl-3.5 pr-2 text-[12px] text-[var(--cf-text)]">
      <Loader2 size={13} className="shrink-0 animate-spin text-[var(--cf-accent)]" />
      <span className="min-w-0 truncate">{t("api.runner.runningNamed", { name })}</span>
      {progress && (
        <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">
          {t("api.runner.progress", { done: progress.done, total: progress.total })}
        </span>
      )}
      {failed > 0 && <span className="shrink-0 text-[var(--cf-danger)]">{t("api.runner.failedSoFar", { n: failed })}</span>}
      <span className="flex-1" />
      <button type="button" onClick={showCollectionRun} className={buttonClass({ variant: "ghost", size: "sm" })}>
        {t("api.runner.seeResults")}
      </button>
      <button type="button" onClick={stopCollectionRun} className={buttonClass({ variant: "ghost", size: "sm" })}>
        <Square size={11} />
        {t("api.runner.stop")}
      </button>
    </div>
  );
}
