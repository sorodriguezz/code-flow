import { useState } from "react";
import { AlertTriangle, ChevronRight, RotateCw, SlidersHorizontal, Terminal, Variable } from "lucide-react";
import { buttonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { readFailure, withPort, type FailureKind } from "../../lib/api/connectionError";
import { useApiModalStore } from "../../state/apiModalStore";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { useApiStore } from "../../state/apiStore";
import { useT } from "../../state/languageStore";
import { tabActions } from "./tabActions";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { ApiResponse } from "../../types/api";

const TITLE: Record<FailureKind, TranslationKey> = {
  refused: "api.fail.refused",
  dns: "api.fail.dns",
  closed: "api.fail.closed",
  network: "api.fail.network",
  tls: "api.fail.tls",
  timeout: "api.fail.timeout",
  cancelled: "api.fail.cancelled",
  url: "api.fail.url",
  graphqlVariables: "api.fail.graphqlVariables",
  other: "api.response.failed",
};

const HINT: Partial<Record<FailureKind, TranslationKey>> = {
  refused: "api.fail.refusedHint",
  dns: "api.fail.dnsHint",
  closed: "api.fail.closedHint",
  network: "api.fail.networkHint",
  tls: "api.fail.tlsHint",
  timeout: "api.fail.timeoutHint",
  url: "api.fail.urlHint",
  graphqlVariables: "api.fail.graphqlVariablesHint",
};

/** «Qué pasó»: why nothing came back, in words, with what there is to do about it. The transport's
 *  own sentence is one click away, for whoever has to search for it. */
export function ResponseError({ tabId, response, onConsole }: { tabId: string; response: ApiResponse; onConsole: () => void }) {
  const t = useT();
  const message = response.error ?? "";
  const failure = readFailure(message, response.sent.url);
  const url = useApiStore((s) => s.openTabs.find((tab) => tab.id === tabId)?.draft.url ?? "");
  const [port, setPort] = useState<string | null>(null);
  const [details, setDetails] = useState(failure.kind === "other");
  const hint = HINT[failure.kind];
  // A port can only be changed where it is written; an address that lives in a variable is changed there.
  const portInUrl = withPort(url, "1") !== null;
  const validPort = port !== null && /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) < 65536;

  const retry = () => tabActions(tabId)?.send();
  const applyPort = () => {
    if (!validPort || port === null) return;
    const next = withPort(url, port);
    if (next === null) return;
    useApiStore.getState().updateDraft(tabId, { url: next });
    setPort(null);
    // After the draft has reached the builder that sends it.
    setTimeout(retry, 0);
  };

  return (
    <div className="h-full overflow-auto p-4">
      <div className="flex max-w-[640px] flex-col gap-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--cf-danger)]" />
          <div className="min-w-0">
            <p className="text-[14px] font-semibold text-[var(--cf-text)]">
              {t(TITLE[failure.kind], { host: failure.host, port: failure.port })}
            </p>
            {hint && <p className="mt-1 text-[12.5px] leading-5 text-[var(--cf-text-muted)]">{t(hint, { host: failure.host, port: failure.port })}</p>}
            <p className="mt-1.5 break-all font-mono text-[11.5px] text-[var(--cf-text-muted)]">
              {response.sent.method} {response.sent.url}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={retry} className={buttonClass({ variant: "primary", size: "sm" })}>
            <RotateCw size={12} />
            {t("api.fail.retry")}
          </button>
          {failure.kind === "refused" && portInUrl && port === null && (
            <button type="button" onClick={() => setPort(failure.port)} className={buttonClass({ variant: "secondary", size: "sm" })}>
              {t("api.fail.changePort")}
            </button>
          )}
          {port !== null && (
            <span className="flex items-center gap-1.5">
              <input
                autoFocus
                value={port}
                inputMode="numeric"
                aria-label={t("api.fail.port")}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applyPort();
                  else if (e.key === "Escape") {
                    e.stopPropagation();
                    setPort(null);
                  }
                }}
                className={fieldClass({ size: "sm", className: "w-[84px] font-mono tabular-nums" })}
              />
              <button type="button" onClick={applyPort} disabled={!validPort} className={buttonClass({ variant: "secondary", size: "sm" })}>
                {t("api.fail.usePort")}
              </button>
            </span>
          )}
          {(failure.kind === "dns" || failure.kind === "url" || (failure.kind === "refused" && !portInUrl)) && url.includes("{{") && (
            <button
              type="button"
              onClick={() => useApiModalStore.getState().openApiModal({ kind: "environments" })}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              <Variable size={12} />
              {t("api.fail.variables")}
            </button>
          )}
          {(failure.kind === "timeout" || failure.kind === "tls") && (
            <button
              type="button"
              onClick={() => useApiRuntimeStore.getState().setTabView(tabId, { panel: "settings" })}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              <SlidersHorizontal size={12} />
              {t("api.fail.settings")}
            </button>
          )}
          <button type="button" onClick={onConsole} className={buttonClass({ variant: "ghost", size: "sm" })}>
            <Terminal size={12} />
            {t("api.fail.console")}
          </button>
        </div>

        {failure.kind !== "cancelled" && (
          <div>
            <button
              type="button"
              aria-expanded={details}
              onClick={() => setDetails((open) => !open)}
              className={buttonClass({ variant: "ghost", size: "sm", className: "-ml-2" })}
            >
              <ChevronRight size={12} className={`transition-transform ${details ? "rotate-90" : ""}`} />
              {t("api.fail.details")}
            </button>
            {details && (
              <p className="mt-1 select-text whitespace-pre-wrap break-words rounded-md bg-[var(--cf-sunken)] px-2.5 py-2 font-mono text-[11.5px] text-[var(--cf-text)]">
                {message}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
