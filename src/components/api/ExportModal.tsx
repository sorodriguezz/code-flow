import { useMemo, useState } from "react";
import { AlertTriangle, Loader2, Upload } from "lucide-react";
import { Checkbox } from "../common/Checkbox";
import { Segmented } from "../common/Segmented";
import { ApiModal, GhostButton, PrimaryButton } from "./ApiModal";
import { parseVariables, useApiStore } from "../../state/apiStore";
import type { ApiExportFormat } from "../../state/apiModalStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { exportNativeCollection, exportOpenApi, exportPostmanCollection } from "../../lib/api/exporters";
import { exportBruno } from "../../lib/api/bruno";
import { exportDatadog, type InteropExport } from "../../lib/api/datadog";
import { apiSaveFile } from "../../lib/tauri/apiCommands";
import type { TranslationKey } from "../../lib/i18n/translations";

/** Every format a collection leaves in, in the order they are offered. `suffix` opens the save dialog
 *  on a name the target tool will recognise. */
export const EXPORT_FORMATS: { id: ApiExportFormat; label: TranslationKey; hint: TranslationKey; suffix: string }[] = [
  { id: "postman", label: "api.export.postman", hint: "api.export.postmanHint", suffix: "postman_collection.json" },
  { id: "bruno", label: "api.export.bruno", hint: "api.export.brunoHint", suffix: "bruno.json" },
  { id: "datadog", label: "api.export.datadog", hint: "api.export.datadogHint", suffix: "datadog.json" },
  { id: "openapi", label: "api.export.openapi", hint: "api.export.openapiHint", suffix: "openapi.json" },
  { id: "codeflow", label: "api.export.codeflow", hint: "api.export.codeflowHint", suffix: "codeflow-api.json" },
];

export function ExportModal({
  collectionId,
  format: initial = "postman",
  onClose,
}: {
  collectionId: string;
  format?: ApiExportFormat;
  onClose: () => void;
}) {
  const t = useT();
  const collection = useApiStore((s) => s.collections.find((c) => c.id === collectionId) ?? null);
  const folders = useApiStore((s) => s.folders);
  const requests = useApiStore((s) => s.requests);
  const environment = useApiStore((s) => s.environments.find((e) => e.id === s.activeEnvironmentId && !e.is_global) ?? null);
  const pushToast = useToastStore((s) => s.pushToast);

  const [format, setFormat] = useState<ApiExportFormat>(initial);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [mode, setMode] = useState<"tests" | "multistep">("tests");
  const [saving, setSaving] = useState(false);

  // OpenAPI describes an interface, not an environment — it has no place to put a secret value,
  // so the toggle is meaningless rather than merely ignored.
  const secretsApply = format !== "openapi";
  const secrets = secretsApply && includeSecrets;

  /** Bruno and Datadog cannot hold everything a request here can; what stays behind is said before
   *  saving, not found out on the other side. */
  const interop = useMemo<InteropExport | null>(() => {
    if (!collection || (format !== "bruno" && format !== "datadog")) return null;
    const opts = {
      includeSecrets: secrets,
      environment: environment ? { name: environment.name, variables: parseVariables(environment.variables) } : null,
    };
    return format === "bruno"
      ? exportBruno(collection, folders, requests, opts)
      : exportDatadog(collection, folders, requests, { ...opts, mode });
  }, [collection, environment, folders, format, mode, requests, secrets]);

  const save = async () => {
    if (!collection) return;
    setSaving(true);
    try {
      const opts = { includeSecrets: secrets };
      const contents = interop
        ? interop.text
        : format === "postman"
          ? exportPostmanCollection(collection, folders, requests, opts)
          : format === "codeflow"
            ? exportNativeCollection(collection, folders, requests, opts)
            : exportOpenApi(collection, folders, requests);

      const suffix = EXPORT_FORMATS.find((entry) => entry.id === format)?.suffix ?? "json";
      const path = await apiSaveFile(`${collection.name || "collection"}.${suffix}`, contents);
      if (path) {
        pushToast(t("api.export.done", { path }), "success");
        onClose();
      }
    } catch (e) {
      pushErrorToast(t("api.toast.exportFailed", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ApiModal
      icon={Upload}
      title={t("api.export.collection")}
      subtitle={collection?.name}
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <GhostButton onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </GhostButton>
          <span className="ml-auto" />
          <PrimaryButton onClick={() => void save()} disabled={saving || !collection || interop?.exported === 0}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            {t("common.save")}
          </PrimaryButton>
        </>
      }
    >
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <span id="cf-api-export-format" className="mb-1.5 block text-[12px] font-medium text-[var(--cf-text-muted)]">
          {t("api.export.format")}
        </span>
        <div role="radiogroup" aria-labelledby="cf-api-export-format" className="flex flex-col gap-1">
          {EXPORT_FORMATS.map((entry) => {
            const active = entry.id === format;
            return (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setFormat(entry.id)}
                className={`flex items-start gap-2.5 rounded-md border px-3 py-2 text-left transition-colors duration-100 ${
                  active
                    ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]"
                    : "border-[var(--cf-border)] hover:bg-[var(--cf-hover)]"
                }`}
              >
                <span
                  aria-hidden
                  className={`mt-[3px] h-3 w-3 shrink-0 rounded-full border ${
                    active ? "border-[4px] border-[var(--cf-accent)]" : "border-[var(--cf-field-border)]"
                  }`}
                />
                <span className="min-w-0">
                  <span className="block text-[13px] text-[var(--cf-text)]">{t(entry.label)}</span>
                  <span className="block text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t(entry.hint)}</span>
                </span>
              </button>
            );
          })}
        </div>

        {format === "datadog" && (
          <div className="mt-4">
            <Segmented
              size="sm"
              layoutId="cf-api-export-datadog"
              ariaLabel={t("api.export.datadog")}
              value={mode}
              onChange={setMode}
              options={[
                { value: "tests", label: t("api.export.ddTests") },
                { value: "multistep", label: t("api.export.ddMultistep") },
              ]}
            />
            <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
              {t(mode === "tests" ? "api.export.ddTestsHint" : "api.export.ddMultistepHint")}
            </p>
          </div>
        )}

        {interop && (
          <p className="mt-3 text-[11.5px] text-[var(--cf-text-muted)]">
            {t("api.export.count", { n: interop.exported })}{" "}
            {environment ? t("api.export.withEnvironment", { name: environment.name }) : t("api.export.withoutEnvironment")}
          </p>
        )}

        <label className={`mt-4 flex items-start gap-2 ${secretsApply ? "cursor-pointer" : "opacity-50"}`}>
          <Checkbox
            checked={secrets}
            disabled={!secretsApply}
            onChange={setIncludeSecrets}
            className="mt-[1px]"
          />
          <span className="min-w-0">
            <span className="block text-[12px] text-[var(--cf-text)]">{t("api.export.includeSecrets")}</span>
            <span className="block text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("api.export.secretsWarning")}</span>
          </span>
        </label>

        {interop && interop.warnings.length > 0 && (
          <div className="mt-4 rounded-md border border-[color-mix(in_oklab,var(--cf-warning)_45%,transparent)] bg-[color-mix(in_oklab,var(--cf-warning)_8%,transparent)] px-3 py-2">
            <p className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--cf-text)]">
              <AlertTriangle size={13} className="shrink-0 text-[var(--cf-warning)]" />
              {t("api.export.warnings", { n: interop.warnings.length })}
            </p>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
              {interop.warnings.map((warning, index) => (
                <li key={index} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </ApiModal>
  );
}
