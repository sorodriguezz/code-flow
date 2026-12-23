import { useEffect, useState } from "react";
import { AlertTriangle, CheckCheck, ChevronRight, CircleHelp, Loader2 } from "lucide-react";
import { buttonClass } from "../common/Button";
import { relativeTime } from "./docParts";
import { describeGitError } from "../../lib/gitErrors";
import type { Freshness } from "../../lib/reviewFreshness";
import type { PrChangesSince } from "../../lib/tauri/commands";
import { useT } from "../../state/languageStore";

/** Files named before the rest are counted. */
const FILES_SHOWN = 12;

/**
 * Whether this review read the pull request's latest commit, always said; and, when it did not, what
 * it is missing — who pushed what, and which files — before spending a review on it.
 */
export function ReviewFreshness({
  freshness,
  checking,
  reviewed,
  head,
  loadChanges,
  onReview,
  onRetry,
}: {
  freshness: Exclude<Freshness, null>;
  /** The host is being read again and the last answer is known to be old. */
  checking: boolean;
  reviewed: string;
  head: string | null;
  /** Reads what is new. `null` for a review with no clone to read it from. */
  loadChanges: ((head: string) => Promise<PrChangesSince>) | null;
  onReview: () => void;
  onRetry: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<PrChangesSince | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const wanted = open && freshness === "stale" && !checking ? head : null;
  useEffect(() => {
    setChanges(null);
    setError(null);
    if (!wanted || !loadChanges) return;
    let gone = false;
    loadChanges(wanted).then(
      (next) => !gone && setChanges(next),
      (e: unknown) => !gone && setError(describeGitError(e, t)),
    );
    return () => {
      gone = true;
    };
    // `loadChanges` is rebuilt on every render; what it reads is named by the two commits.
  }, [wanted, reviewed, attempt]);

  const commit = <code className="font-mono text-[11px]">{reviewed.slice(0, 7)}</code>;

  if (checking) {
    return (
      <p className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <Loader2 size={13} className="shrink-0 animate-spin" />
        {t("pr.freshChecking")}
      </p>
    );
  }
  if (freshness === "current") {
    return (
      <p className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]" title={t("pr.freshCurrentHint")}>
        <CheckCheck size={13} className="shrink-0 text-[var(--cf-success)]" />
        <span>
          {t("pr.freshCurrent")} · {commit}
        </span>
      </p>
    );
  }
  if (freshness === "unknown") {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--cf-text-muted)]">
        <CircleHelp size={13} className="shrink-0 text-[var(--cf-warning)]" />
        <span className="min-w-0">
          {t("pr.freshUnknown")} · {commit}
        </span>
        <button onClick={onRetry} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t("services.tryAgain")}
        </button>
      </div>
    );
  }

  const authors = changes ? [...new Set(changes.commits.map((c) => c.author).filter(Boolean))] : [];
  const hidden = changes ? changes.total_commits - changes.commits.length : 0;
  return (
    <div className="rounded-md bg-[color-mix(in_oklab,var(--cf-warning)_12%,transparent)] text-[12px] text-[var(--cf-text)]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-1.5 pl-2.5 pr-1.5">
        <AlertTriangle size={14} className="shrink-0 text-[var(--cf-warning)]" />
        <p className="min-w-[11rem] flex-1">
          <b className="font-semibold">{t("pr.freshStale")}</b>{" "}
          <span className="text-[var(--cf-text-muted)]">
            {t("pr.freshStaleReviewed")} {commit}
          </span>
        </p>
        {loadChanges && head && (
          <button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className={buttonClass({ variant: "ghost", size: "sm" })}
          >
            <ChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
            {t("pr.freshSeeNew")}
          </button>
        )}
        <button onClick={onReview} className={buttonClass({ variant: "secondary", size: "sm" })}>
          {t("pr.freshReviewNew")}
        </button>
      </div>
      {wanted && (
        <div className="space-y-2 border-t border-[color-mix(in_oklab,var(--cf-warning)_25%,transparent)] px-2.5 py-2">
          {!changes && !error && (
            <p className="flex items-center gap-1.5 text-[var(--cf-text-muted)]">
              <Loader2 size={12} className="animate-spin" />
              {t("pr.freshLoading")}
            </p>
          )}
          {error && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 select-text break-words">{t("pr.freshLoadFailed", { error })}</p>
              <button onClick={() => setAttempt(attempt + 1)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                {t("services.tryAgain")}
              </button>
            </div>
          )}
          {changes && (
            <>
              {changes.rewritten && <p className="text-[var(--cf-text-muted)]">{t("pr.freshRewritten")}</p>}
              <p>
                {t(changes.total_commits === 1 ? "pr.freshCommitsOne" : "pr.freshCommits", { n: changes.total_commits })}
                {authors.length > 0 && ` ${t("pr.freshBy", { authors: authors.join(", ") })}`}
              </p>
              {changes.commits.length > 0 && (
                <ul className="max-h-48 select-text space-y-1 overflow-y-auto">
                  {changes.commits.map((c) => (
                    <li key={c.short_id} className="flex items-baseline gap-2">
                      <code className="shrink-0 font-mono text-[11px] text-[var(--cf-text-muted)]">{c.short_id.slice(0, 7)}</code>
                      <span className="min-w-0 flex-1 truncate" title={c.summary}>
                        {c.summary}
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--cf-text-muted)]">
                        {c.author} · {relativeTime(c.timestamp * 1000, t)}
                      </span>
                    </li>
                  ))}
                  {hidden > 0 && <li className="text-[var(--cf-text-muted)]">{t("pr.freshMore", { n: hidden })}</li>}
                </ul>
              )}
              {changes.files.length > 0 ? (
                <div>
                  <p className="text-[var(--cf-text-muted)]">
                    {t(changes.files.length === 1 ? "pr.freshFilesOne" : "pr.freshFiles", { n: changes.files.length })}
                  </p>
                  <ul className="select-text font-mono text-[11px]">
                    {changes.files.slice(0, FILES_SHOWN).map((file) => (
                      <li key={file} className="truncate" title={file}>
                        {file}
                      </li>
                    ))}
                    {changes.files.length > FILES_SHOWN && (
                      <li className="font-sans text-[var(--cf-text-muted)]">
                        {t("pr.freshMore", { n: changes.files.length - FILES_SHOWN })}
                      </li>
                    )}
                  </ul>
                </div>
              ) : (
                <p className="text-[var(--cf-text-muted)]">{t("pr.freshNoFiles")}</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
