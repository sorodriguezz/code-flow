import { useEffect } from "react";
import { Download, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { useT } from "../../../state/languageStore";
import { listenToDataEngine, useDataFilesStore } from "../../../state/dataFilesStore";
import { formatBytes } from "../../../lib/db/drivers";

/**
 * What is shown in place of a file's contents while there is no DuckDB to read it with.
 *
 * The same promise the driver download makes: before anything is fetched it says what, from where
 * and how big, and that the file is checked against a known digest. Nothing is downloaded until
 * the button is pressed, and a `duckdb` the user already has is used instead.
 */
export function EngineSetup() {
  const t = useT();
  const engine = useDataFilesStore((s) => s.engine);
  const installing = useDataFilesStore((s) => s.installing);
  const progress = useDataFilesStore((s) => s.progress);
  const installError = useDataFilesStore((s) => s.installError);
  const store = useDataFilesStore.getState();

  useEffect(() => listenToDataEngine(), []);

  if (engine === null) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--cf-text-muted)]" role="status">
        <Loader2 size={13} className="animate-spin" />
        {t("datafiles.engine.looking")}
      </div>
    );
  }

  const download = engine.download;
  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done * 100) / progress.total)) : 0;

  return (
    <div className="flex h-full items-center justify-center overflow-auto p-6">
      <div className="flex w-full max-w-[34rem] flex-col gap-3">
        <h2 className="text-[15px] font-semibold text-[var(--cf-text)]">{t("datafiles.engine.title")}</h2>
        <p className="text-[13px] leading-relaxed text-[var(--cf-text-muted)]">{t("datafiles.engine.why")}</p>

        {engine.outdated && (
          <p className="rounded-md bg-[color-mix(in_oklab,var(--cf-warning)_14%,transparent)] px-2.5 py-2 text-[12px] leading-snug text-[var(--cf-text)]">
            {t("datafiles.engine.outdated", { version: engine.outdated, minimum: engine.minimum })}
          </p>
        )}

        {download ? (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-3 text-[12px]">
              <dt className="text-[var(--cf-text-faint)]">{t("datafiles.engine.what")}</dt>
              <dd className="min-w-0 text-[var(--cf-text)]">
                DuckDB {download.version} · <span className="font-mono text-[11.5px]">{download.file}</span>
              </dd>
              <dt className="text-[var(--cf-text-faint)]">{t("datafiles.engine.from")}</dt>
              <dd className="min-w-0 break-all font-mono text-[11.5px] text-[var(--cf-text)]">{download.url}</dd>
              <dt className="text-[var(--cf-text-faint)]">{t("datafiles.engine.size")}</dt>
              <dd className="tabular-nums text-[var(--cf-text)]">{formatBytes(download.size)}</dd>
            </dl>
            <p className="flex items-start gap-1.5 text-[12px] leading-snug text-[var(--cf-text-muted)]">
              <ShieldCheck size={13} className="mt-[2px] shrink-0 text-[var(--cf-text-faint)]" aria-hidden />
              {t("datafiles.engine.verified")}
            </p>

            {installing ? (
              <div className="flex flex-col gap-2">
                <div
                  className="h-1.5 overflow-hidden rounded-full bg-[var(--cf-hover)]"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-label={t("datafiles.engine.downloading")}
                >
                  <div className="h-full rounded-full bg-[var(--cf-accent)] transition-[width]" style={{ width: `${percent}%` }} />
                </div>
                <div className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
                  <Loader2 size={12} className="animate-spin" aria-hidden />
                  <span className="tabular-nums" role="status">
                    {progress?.phase === "extracting"
                      ? t("datafiles.engine.extracting")
                      : t("datafiles.engine.progress", {
                          done: formatBytes(progress?.done ?? 0),
                          total: formatBytes(progress?.total || download.size),
                        })}
                  </span>
                  <button type="button" onClick={() => store.cancelInstall()} className={buttonClass({ size: "sm", variant: "ghost", className: "ml-auto" })}>
                    {t("common.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void store.install()} className={buttonClass({ variant: "primary" })}>
                  <Download size={14} />
                  {t("datafiles.engine.download")}
                </button>
                <button type="button" onClick={() => void store.refreshEngine()} className={buttonClass({ variant: "ghost" })}>
                  <RefreshCw size={13} />
                  {t("datafiles.engine.lookAgain")}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("datafiles.engine.noBuild", { minimum: engine.minimum })}</p>
            <div>
              <button type="button" onClick={() => void store.refreshEngine()} className={buttonClass({ variant: "secondary" })}>
                <RefreshCw size={13} />
                {t("datafiles.engine.lookAgain")}
              </button>
            </div>
          </>
        )}

        {installError && (
          <p role="alert" className="whitespace-pre-wrap break-words rounded-md border border-[var(--cf-danger)]/40 bg-[var(--cf-danger)]/[0.06] p-2 text-[12px] text-[var(--cf-danger)]">
            {t("datafiles.engine.failed", { error: installError })}
          </p>
        )}
        <p className="text-[11.5px] leading-snug text-[var(--cf-text-faint)]">{t("datafiles.engine.own", { minimum: engine.minimum })}</p>
      </div>
    </div>
  );
}
