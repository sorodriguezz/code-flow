/**
 * The sources of telemetry of a workspace: where each one answers, how to sign in, and whether a
 * model may ask it. The token goes to the keychain and is never read back — a saved one shows as
 * «saved». Raised over «Investigar», which is what opens it.
 */
import { useEffect, useState } from "react";
import { Activity, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { ApiModal } from "../api/ApiModal";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { chipClass, fieldClass } from "../common/recipes";
import { KINDS, KIND_ADDRESS, KIND_LABEL, blankSpec } from "../../lib/observe/model";
import { observeDeleteSource, observeGetStatus, observeHasSecret, observeSaveSource, observeSetSecret, type ObserveKind, type ObserveSource } from "../../lib/tauri/observeCommands";
import { confirmAction } from "../../state/confirmStore";
import { useT } from "../../state/languageStore";

const LABEL = "flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]";

export function SourcesDialog({ workspaceId, sources, startWith, onClose, onChanged }: { workspaceId: string; sources: ObserveSource[]; startWith?: ObserveKind | null; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  // `null`: the list. `"new"`: a blank form. Otherwise the source being edited.
  const [editing, setEditing] = useState<ObserveSource | "new" | null>(sources.length === 0 || startWith ? "new" : null);

  if (editing) {
    return (
      <SourceForm
        workspaceId={workspaceId}
        existing={editing === "new" ? null : editing}
        kind={startWith ?? "prometheus"}
        onClose={() => (sources.length === 0 ? onClose() : setEditing(null))}
        onSaved={() => {
          onChanged();
          setEditing(null);
        }}
      />
    );
  }

  const remove = async (source: ObserveSource) => {
    if (!(await confirmAction(t("observe.sources.confirmDelete", { name: source.name }), true, t("common.delete")))) return;
    await observeDeleteSource(source.id).catch(() => undefined);
    onChanged();
  };

  return (
    <ApiModal
      icon={Activity}
      title={t("observe.sources.title")}
      subtitle={t("observe.sources.subtitle")}
      width="max-w-xl"
      raised
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={() => setEditing("new")} className={`mr-auto ${buttonClass({ variant: "ghost", size: "sm" })}`}>
            <Plus size={13} />
            {t("observe.sources.add")}
          </button>
          <button type="button" onClick={onClose} className={buttonClass({ variant: "primary", size: "sm" })}>
            {t("common.close")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-1 p-3">
        {sources.map((source) => (
          <div key={source.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--cf-hover)]">
            <span className={chipClass("neutral")}>{KIND_LABEL[source.kind]}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-[var(--cf-text)]">{source.name}</span>
              <span className="block truncate font-mono text-[11px] text-[var(--cf-text-faint)]">{source.spec.url}</span>
            </span>
            {source.spec.aiAccess === "read" && <span className={chipClass("accent")}>{t("observe.sources.aiChip")}</span>}
            <button type="button" aria-label={t("common.edit")} onClick={() => setEditing(source)} className={iconButtonClass({ size: "xs" })}>
              <Pencil size={12} />
            </button>
            <button type="button" aria-label={t("common.delete")} onClick={() => void remove(source)} className={iconButtonClass({ size: "xs" })}>
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
    </ApiModal>
  );
}

function SourceForm({ workspaceId, existing, kind: firstKind, onClose, onSaved }: { workspaceId: string; existing: ObserveSource | null; kind: ObserveKind; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState<ObserveKind>(existing?.kind ?? firstKind);
  const [spec, setSpec] = useState(existing?.spec ?? blankSpec(firstKind));
  const [secret, setSecret] = useState("");
  const [hasSecret, setHasSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState("");
  // Saved once by «Probar»: saving again changes that one instead of adding a second.
  const [savedId, setSavedId] = useState(existing?.id ?? "");

  useEffect(() => {
    if (!existing) return;
    void observeHasSecret(existing.id)
      .then(setHasSecret)
      .catch(() => setHasSecret(false));
  }, [existing]);

  const set = <K extends keyof typeof spec>(key: K, value: (typeof spec)[K]) => setSpec((current) => ({ ...current, [key]: value }));
  const pickKind = (next: ObserveKind) => {
    // A new source moves to where a local one of that kind listens, unless the address was typed.
    if (!existing && spec.url === KIND_ADDRESS[kind]) set("url", KIND_ADDRESS[next]);
    setKind(next);
    setTried("");
  };

  const save = async (thenTry: boolean) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setTried("");
    try {
      const saved = await observeSaveSource({ id: savedId, workspaceId, name: name.trim() || KIND_LABEL[kind], kind, spec });
      setSavedId(saved.id);
      // An empty box on a saved source means «leave the token as it is».
      if (secret) await observeSetSecret(saved.id, secret);
      if (thenTry) {
        setTried(await observeGetStatus(saved.id));
        setHasSecret(hasSecret || secret !== "");
      } else {
        onSaved();
      }
    } catch (why) {
      setError(String(why));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ApiModal
      icon={Activity}
      title={existing ? t("observe.sources.edit") : t("observe.sources.new")}
      subtitle={t("observe.sources.subtitle")}
      width="max-w-xl"
      raised
      busy={busy}
      dismissOnBackdrop={false}
      onClose={() => (savedId && !existing ? onSaved() : onClose())}
      footer={
        <>
          <button type="button" onClick={() => void save(true)} disabled={busy || !spec.url.trim()} className={`mr-auto ${buttonClass({ variant: "ghost", size: "sm" })}`}>
            {busy && <Loader2 size={13} className="animate-spin" />}
            {t("observe.sources.test")}
          </button>
          <button type="button" onClick={() => (savedId && !existing ? onSaved() : onClose())} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("common.cancel")}
          </button>
          <button type="button" onClick={() => void save(false)} disabled={busy || !spec.url.trim()} className={buttonClass({ variant: "primary", size: "sm" })}>
            {t("common.save")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="grid grid-cols-[1fr_180px] gap-3">
          <label className={LABEL}>
            {t("observe.sources.name")}
            <input className={fieldClass({ className: "w-full" })} value={name} onChange={(e) => setName(e.target.value)} placeholder={KIND_LABEL[kind]} autoFocus />
          </label>
          <label className={LABEL}>
            {t("observe.sources.kind")}
            <Select value={kind} onChange={(value) => pickKind(value as ObserveKind)} options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} ariaLabel={t("observe.sources.kind")} />
          </label>
        </div>
        <label className={LABEL}>
          {t("observe.sources.address")}
          <input className={fieldClass({ className: "w-full font-mono" })} value={spec.url} onChange={(e) => set("url", e.target.value)} placeholder={KIND_ADDRESS[kind]} spellCheck={false} />
          <span className="text-[11px] text-[var(--cf-text-faint)]">{t(`observe.sources.hint.${kind}`)}</span>
        </label>
        <div className="grid grid-cols-[180px_1fr] gap-3">
          <label className={LABEL}>
            {t("observe.sources.auth")}
            <Select
              value={spec.auth}
              onChange={(value) => set("auth", value)}
              options={[
                { value: "", label: t("observe.sources.authNone") },
                { value: "basic", label: t("observe.sources.authBasic") },
                { value: "bearer", label: t("observe.sources.authBearer") },
              ]}
              ariaLabel={t("observe.sources.auth")}
            />
          </label>
          {spec.auth === "basic" && (
            <label className={LABEL}>
              {t("observe.sources.user")}
              <input className={fieldClass({ className: "w-full" })} value={spec.user} onChange={(e) => set("user", e.target.value)} spellCheck={false} autoComplete="off" />
            </label>
          )}
        </div>
        {spec.auth !== "" && (
          <label className={LABEL}>
            {spec.auth === "basic" ? t("observe.sources.password") : t("observe.sources.token")}
            <input className={fieldClass({ className: "w-full" })} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={hasSecret ? t("observe.sources.secretSaved") : ""} autoComplete="off" />
          </label>
        )}
        {kind !== "jaeger" && (
          <label className={LABEL}>
            {t("observe.sources.tenant")}
            <input className={fieldClass({ className: "w-full" })} value={spec.tenant} onChange={(e) => set("tenant", e.target.value)} spellCheck={false} placeholder={t("observe.sources.tenantPlaceholder")} />
          </label>
        )}
        <label className="flex items-start gap-2 text-[12px] text-[var(--cf-text)]">
          <Checkbox checked={spec.aiAccess === "read"} onChange={(checked) => set("aiAccess", checked ? "read" : "")} className="mt-0.5" />
          <span>
            {t("observe.sources.ai")}
            <span className="block text-[11px] text-[var(--cf-text-faint)]">{t("observe.sources.aiHint")}</span>
          </span>
        </label>
        {tried && <p className={`${chipClass("ok")} !h-auto self-start py-1`}>{t("observe.sources.answers", { what: tried })}</p>}
        {error && <p className="rounded-md bg-[var(--cf-sunken)] px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">{error}</p>}
      </div>
    </ApiModal>
  );
}
