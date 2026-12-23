import { useMemo, useState } from "react";
import { AlertTriangle, Send, X } from "lucide-react";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { valueElsewhere } from "../../lib/api/preflight";
import { useApiStore } from "../../state/apiStore";
import { useT } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";

export interface Preflight {
  tabId: string;
  /** The variables the send would leave as they are written. */
  names: string[];
  /** Whether the send that was stopped was «Enviar y descargar». */
  download: boolean;
}

/**
 * What a send with unresolved variables turns into: the names, and a place to give each one a value
 * without leaving the request. A value is saved where a new variable belongs — the active
 * environment, or the collection when there is none — so the next send has it too.
 */
export function PreflightPanel({
  preflight,
  onClose,
  onSend,
}: {
  preflight: Preflight;
  onClose: () => void;
  /** `true`: send with the variables as they are written. */
  onSend: (anyway: boolean) => void;
}) {
  const t = useT();
  const environments = useApiStore((s) => s.environments);
  const activeEnvironmentId = useApiStore((s) => s.activeEnvironmentId);
  const collectionId = useApiStore((s) => s.openTabs.find((tab) => tab.id === preflight.tabId)?.collectionId ?? null);
  const collectionName = useApiStore((s) => s.collections.find((collection) => collection.id === collectionId)?.name ?? null);
  const environment = environments.find((candidate) => candidate.id === activeEnvironmentId && !candidate.is_global) ?? null;
  const scope = environment ? "environment" : collectionName !== null ? "collection" : "global";
  const where = environment?.name ?? collectionName ?? t("api.scope.global");

  const offers = useMemo(
    () => new Map(preflight.names.map((name) => [name, valueElsewhere(name, environments, activeEnvironmentId)])),
    [preflight.names, environments, activeEnvironmentId],
  );
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const given = preflight.names.filter((name) => (values[name] ?? "") !== "");

  const saveAndSend = async () => {
    if (given.length === 0 || saving) return;
    setSaving(true);
    try {
      for (const name of given) {
        await useApiStore.getState().setVariable(scope, name, values[name], collectionId, offers.get(name)?.secret ?? false);
      }
      onSend(false);
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="group"
      aria-label={t("api.preflight.title", { n: preflight.names.length })}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.stopPropagation();
        onClose();
      }}
      className="mx-3.5 mb-2.5 flex max-h-[45%] shrink-0 flex-col gap-2 overflow-auto rounded-lg border border-[color-mix(in_oklab,var(--cf-warning)_45%,transparent)] bg-[color-mix(in_oklab,var(--cf-warning)_9%,transparent)] px-3 py-2.5"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--cf-warning)]" />
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-medium text-[var(--cf-text)]">{t("api.preflight.title", { n: preflight.names.length })}</p>
          <p className="text-[12px] text-[var(--cf-text-muted)]">{t("api.preflight.body", { where })}</p>
        </div>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className={iconButtonClass({ size: "xs" })}>
          <X size={13} />
        </button>
      </div>

      {preflight.names.map((name, index) => {
        const offer = offers.get(name) ?? null;
        return (
          <div key={name} className="flex flex-wrap items-center gap-2">
            <code className="w-[170px] shrink-0 truncate font-mono text-[12px] text-[var(--cf-text)]" title={`{{${name}}}`}>
              {`{{${name}}}`}
            </code>
            <input
              autoFocus={index === 0}
              // A secret of another environment is used, never shown.
              type={offer?.secret && values[name] === offer.value ? "password" : "text"}
              value={values[name] ?? ""}
              spellCheck={false}
              autoComplete="off"
              placeholder={t("api.preflight.value")}
              aria-label={t("api.preflight.valueOf", { name })}
              onChange={(e) => setValues((all) => ({ ...all, [name]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void saveAndSend();
              }}
              className={fieldClass({ size: "sm", className: "min-w-[140px] flex-1 font-mono" })}
            />
            {offer && values[name] !== offer.value && (
              <button
                type="button"
                onClick={() => setValues((all) => ({ ...all, [name]: offer.value }))}
                className={buttonClass({ variant: "ghost", size: "sm", className: "max-w-[220px]" })}
              >
                <span className="truncate">{t("api.preflight.useFrom", { name: offer.environment })}</span>
              </button>
            )}
          </div>
        );
      })}

      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" onClick={() => onSend(true)} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t("api.preflight.anyway")}
        </button>
        <button
          type="button"
          onClick={() => void saveAndSend()}
          disabled={given.length === 0 || saving}
          className={buttonClass({ variant: "primary", size: "sm" })}
        >
          <Send size={12} />
          {t("api.preflight.saveAndSend")}
        </button>
      </div>
    </div>
  );
}
