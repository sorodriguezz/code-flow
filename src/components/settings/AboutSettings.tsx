import { useCallback, useEffect, useState } from "react";
import { Bug, ClipboardCopy, Copy, FolderOpen, RefreshCw, ScrollText } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ApiModal } from "../api/ApiModal";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Markdown } from "../common/Markdown";
import { Tooltip } from "../common/Tooltip";
import { useT } from "../../state/languageStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { revealInFileManager } from "../../lib/tauri/commands";
import { writeClipboardText } from "../../lib/clipboard";
import {
  appDiagnostics,
  diagnosticsProblems,
  diagnosticsReport,
  newIssueUrl,
  thirdPartyNotices,
  type AppDiagnostics,
  type LoggedProblem,
} from "../../lib/diagnostics";

/** `2026-11-30 19:00:02.000-03:00`, as the log stamps it, in the reader's own format. */
function problemTime(at: string): string {
  const date = new Date(at.replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return at;
  const today = new Date().toDateString() === date.toDateString();
  return today ? date.toLocaleTimeString() : date.toLocaleString();
}

/**
 * «Errores recientes»: the log's errors and warnings, newest first.
 *
 * A user who says «it gave an error» could only be asked for the whole log. Every error the app
 * shows or catches is written to it now (`lib/diagnostics.ts`), and this lists them where the user
 * already is, so the line that matters can be read, or copied alone, without opening a file.
 */
function RecentProblems() {
  const t = useT();
  const [problems, setProblems] = useState<LoggedProblem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setProblems(await diagnosticsProblems());
    } catch {
      setProblems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const all = problems ?? [];
  const errors = all.filter((p) => p.level === "error").length;
  const shown = onlyErrors ? all.filter((p) => p.level === "error") : all;
  const copyOne = (problem: LoggedProblem) =>
    void writeClipboardText(`${problem.at}  ${problem.level.toUpperCase()}  ${problem.message}`)
      .then(() => pushSuccessToast(t("about.copied")))
      .catch((e: unknown) => pushErrorToast(String(e)));

  return (
    <section className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="m-0 text-[13px] font-semibold">{t("about.problems")}</h4>
        {problems !== null && all.length > 0 && (
          <span className="text-[12px] tabular-nums text-[var(--cf-text-muted)]">
            {t("about.problemsCount", { errors, warnings: all.length - errors })}
          </span>
        )}
        <span className="flex-1" />
        {all.length > 0 && (
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
            <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />
            {t("about.problemsOnlyErrors")}
          </label>
        )}
        <Tooltip label={t("about.problemsRefresh")}>
          <button type="button" disabled={loading} onClick={() => void load()} aria-label={t("about.problemsRefresh")} className={iconButtonClass({ size: "sm" })}>
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </button>
        </Tooltip>
      </div>
      <p className="m-0 mt-1 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("about.problemsHint")}</p>
      <div className="mt-2 max-h-[340px] overflow-y-auto rounded-lg border border-[var(--cf-border)]">
        {problems === null ? (
          <p className="m-0 px-3 py-3 text-[12px] text-[var(--cf-text-muted)]">…</p>
        ) : shown.length === 0 ? (
          <p className="m-0 px-3 py-3 text-[12px] text-[var(--cf-text-muted)]">{t("about.problemsEmpty")}</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {shown.map((problem, index) => (
              <li key={`${problem.at}-${index}`} className="group flex items-start gap-2 border-b border-[var(--cf-border)] py-1.5 pl-3 pr-1.5 last:border-b-0">
                <span
                  title={problem.level === "error" ? t("about.problemLevelError") : t("about.problemLevelWarn")}
                  className={`mt-[5px] h-2 w-2 shrink-0 rounded-full ${problem.level === "error" ? "bg-[var(--cf-danger)]" : "bg-[var(--cf-warning)]"}`}
                />
                <span className="w-[92px] shrink-0 pt-px text-[11.5px] tabular-nums text-[var(--cf-text-muted)]" title={problem.at}>
                  {problemTime(problem.at)}
                </span>
                <span className="min-w-0 flex-1 select-text font-mono text-[11.5px] leading-snug [overflow-wrap:anywhere] line-clamp-3" title={problem.message}>
                  {problem.message}
                </span>
                <button
                  type="button"
                  onClick={() => copyOne(problem)}
                  title={t("about.problemsCopyOne")}
                  aria-label={t("about.problemsCopyOne")}
                  className={`${iconButtonClass({ size: "sm" })} shrink-0 opacity-0 focus-visible:opacity-100 group-hover:opacity-100`}
                >
                  <Copy size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/**
 * Settings › General › About and diagnostics: what this build is, where its log lives, and the way to
 * report a problem.
 *
 * All three were in the macOS Help menu and nowhere else, so on Windows and Linux there was no way to
 * find the log folder, copy what a bug report needs, or even see the version without opening the
 * update notes. The explanations live in tooltips; the pane is its facts and its three buttons.
 */
export function AboutPane() {
  const t = useT();
  const [info, setInfo] = useState<AppDiagnostics | null>(null);
  const [copying, setCopying] = useState(false);
  // Read on demand, not with the pane: it is ~80 KB of text nobody needs until they ask for it.
  const [notices, setNotices] = useState<string | null>(null);

  useEffect(() => {
    void appDiagnostics()
      .then(setInfo)
      .catch(() => {});
  }, []);

  const system = info ? `${info.os} ${info.osVersion} (${info.arch})` : "…";

  const copy = async () => {
    setCopying(true);
    try {
      await writeClipboardText(await diagnosticsReport());
      pushSuccessToast(t("about.copied"));
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setCopying(false);
    }
  };

  const report = () => {
    const body = t("about.issueBody", { version: info?.version ?? "?", system });
    void openUrl(newIssueUrl(body)).catch((e: unknown) => pushErrorToast(String(e)));
  };

  const rows: [string, string, string | null][] = [
    [t("about.version"), info?.version ?? "…", null],
    [t("about.system"), system, null],
    [t("about.data"), info?.stateDir ?? "…", info?.stateDir ?? null],
  ];

  return (
    <>
      <div className="overflow-hidden rounded-lg border border-[var(--cf-border)]">
        {rows.map(([label, value, reveal]) => (
          <div
            key={label}
            className="flex min-h-10 items-center gap-2 border-b border-[var(--cf-border)] py-1.5 pl-3 pr-2 last:border-b-0"
          >
            <span className="w-[150px] shrink-0 text-[13px] text-[var(--cf-text-muted)]">{label}</span>
            <span className="min-w-0 flex-1 select-text truncate font-mono text-[12px]" title={value}>
              {value}
            </span>
            {reveal && (
              <Tooltip label={t("settings.dataReveal")}>
                <button
                  type="button"
                  onClick={() => void revealInFileManager(reveal).catch((e: unknown) => pushErrorToast(String(e)))}
                  aria-label={t("settings.dataReveal")}
                  className={iconButtonClass({ size: "sm" })}
                >
                  <FolderOpen size={14} />
                </button>
              </Tooltip>
            )}
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!info}
          onClick={() => info && void revealInFileManager(info.logsDir).catch((e: unknown) => pushErrorToast(String(e)))}
          className={buttonClass({ variant: "secondary", size: "md" })}
        >
          <FolderOpen size={14} />
          {t("about.revealLogs")}
        </button>
        <Tooltip label={t("about.copyDiagnostics")} description={t("about.copyDiagnosticsHint")}>
          <button
            type="button"
            disabled={copying}
            onClick={() => void copy()}
            className={buttonClass({ variant: "secondary", size: "md" })}
          >
            <ClipboardCopy size={14} />
            {t("about.copyDiagnostics")}
          </button>
        </Tooltip>
        <Tooltip label={t("about.reportIssue")} description={t("about.reportIssueHint")}>
          <button type="button" onClick={report} className={buttonClass({ variant: "secondary", size: "md" })}>
            <Bug size={14} />
            {t("about.reportIssue")}
          </button>
        </Tooltip>
        <Tooltip label={t("about.thirdParty")} description={t("about.thirdPartyHint")}>
          <button
            type="button"
            onClick={() => void thirdPartyNotices().then(setNotices).catch((e: unknown) => pushErrorToast(String(e)))}
            className={buttonClass({ variant: "secondary", size: "md" })}
          >
            <ScrollText size={14} />
            {t("about.thirdParty")}
          </button>
        </Tooltip>
      </div>

      <RecentProblems />

      {notices !== null && (
        <ApiModal
          icon={ScrollText}
          title={t("about.thirdParty")}
          width="max-w-3xl"
          height="h-[80vh]"
          // Opened from inside Settings, itself a `z-50` overlay — without this the dialog lands
          // underneath it and all the user sees is the screen going darker.
          raised
          onClose={() => setNotices(null)}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <Markdown source={notices} className="cf-markdown-preview select-text text-[13px]" />
          </div>
        </ApiModal>
      )}
    </>
  );
}
