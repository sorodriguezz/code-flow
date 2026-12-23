import { useState } from "react";
import { Check, ChevronRight, Loader2, Minus, X } from "lucide-react";
import { buttonClass } from "../common/Button";
import type { ConnectFailure, ConnectFix, ConnectStage } from "../../lib/db/connectionFailure";
import { useT } from "../../state/languageStore";

const STAGES: ConnectStage[] = ["reach", "login", "database"];

/**
 * How far a failed test got, what stopped it, and the change that would fix it as a button. The
 * driver's own message is one click away — or in full view when nothing better can be said.
 */
export function ConnectionFailure({
  failure,
  message,
  busy,
  onFix,
}: {
  failure: ConnectFailure;
  message: string;
  busy: boolean;
  onFix: (fix: ConnectFix) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { stage, reason, fix } = failure;
  const known = reason !== "other" && reason !== "file";
  const stopped = stage ? STAGES.indexOf(stage) : -1;
  const fixLabel = !fix
    ? ""
    : fix.kind === "port"
      ? t("db.fix.port", { port: String(fix.port) })
      : fix.kind === "ssl"
        ? t(fix.ssl === "require" ? "db.fix.sslOn" : "db.fix.sslOff")
        : fix.field === "port"
          ? t("db.fix.checkPort")
          : t(`db.fix.${fix.field}`);
  return (
    <div role="alert" className="max-h-56 space-y-2 overflow-auto rounded-lg border border-[var(--cf-danger)]/40 bg-[var(--cf-danger)]/[0.07] p-2.5 text-[12px]">
      {stopped >= 0 && (
        <ol className="flex flex-wrap gap-x-4 gap-y-1">
          {STAGES.map((entry, index) => (
            <li
              key={entry}
              aria-label={`${t(`db.stage.${entry}`)}: ${t(index < stopped ? "db.stage.done" : index === stopped ? "db.stage.failed" : "db.stage.pending")}`}
              className={`flex items-center gap-1.5 ${index > stopped ? "text-[var(--cf-text-faint)]" : "text-[var(--cf-text)]"}`}
            >
              {index < stopped ? (
                <Check size={13} className="text-[var(--cf-success)]" />
              ) : index === stopped ? (
                <X size={13} className="text-[var(--cf-danger)]" />
              ) : (
                <Minus size={13} />
              )}
              {t(`db.stage.${entry}`)}
            </li>
          ))}
        </ol>
      )}
      <p className="break-words text-[12.5px] font-medium leading-snug text-[var(--cf-text)]">{known ? t(`db.fail.${reason}`) : message}</p>
      <div className="flex flex-wrap items-center gap-2">
        {fix && (
          <button type="button" disabled={busy} onClick={() => onFix(fix)} className={buttonClass({ variant: "secondary", size: "sm" })}>
            {busy && <Loader2 size={12} className="animate-spin" />}
            {fixLabel}
          </button>
        )}
        {known && (
          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            className="flex items-center gap-1 text-[12px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
          >
            <ChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
            {t("db.originalMessage")}
          </button>
        )}
      </div>
      {known && open && (
        <pre className="select-text whitespace-pre-wrap break-words font-mono text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{message}</pre>
      )}
    </div>
  );
}
