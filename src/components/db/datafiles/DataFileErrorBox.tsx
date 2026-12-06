import { AlertCircle } from "lucide-react";
import { useT } from "../../../state/languageStore";
import { readDataFileError } from "../../../lib/datafiles/errors";

/**
 * A failed run, said in two parts: the sentence this app words (why it was refused, in the user's
 * language) and DuckDB's own message under it, as it came — it names the line and the column.
 */
export function DataFileErrorBox({ error, className = "" }: { error: string; className?: string }) {
  const t = useT();
  const read = readDataFileError(error);
  return (
    <div
      role="alert"
      className={`flex items-start gap-2 rounded-md border border-[var(--cf-danger)]/40 bg-[var(--cf-danger)]/[0.06] p-2 text-left text-[12px] text-[var(--cf-danger)] ${className}`}
    >
      <AlertCircle size={13} className="mt-[2px] shrink-0" aria-hidden />
      <div className="min-w-0">
        {read.message && <p className="leading-snug">{t(read.message)}</p>}
        {read.detail && (
          <pre className={`max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] ${read.message ? "mt-1 opacity-90" : ""}`}>
            {read.detail}
          </pre>
        )}
      </div>
    </div>
  );
}
