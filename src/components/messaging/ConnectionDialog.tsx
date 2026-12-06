/**
 * A broker connection: its kind, where it is, how to sign in, and what a model may do on it. The
 * password goes to the keychain and is never read back — an existing one shows as «saved».
 */
import { useEffect, useState } from "react";
import { Loader2, RadioTower } from "lucide-react";
import { ApiModal } from "../api/ApiModal";
import { buttonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { chipClass, fieldClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { KINDS, KIND_LABEL, blankSpec } from "../../lib/messaging/model";
import {
  messagingGetOverview,
  messagingHasSecret,
  messagingSaveConnection,
  messagingSetSecret,
  type MessagingAiAccess,
  type MessagingConnection,
  type MessagingKind,
  type MessagingOverview,
} from "../../lib/tauri/messagingCommands";

const LABEL = "flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]";

export function ConnectionDialog({ workspaceId, existing, onClose, onSaved }: { workspaceId: string; existing: MessagingConnection | null; onClose: () => void; onSaved: (connection: MessagingConnection) => void }) {
  const t = useT();
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState<MessagingKind>(existing?.kind ?? "kafka");
  const [spec, setSpec] = useState(existing?.spec ?? blankSpec("kafka"));
  const [secret, setSecret] = useState("");
  const [hasSecret, setHasSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState<MessagingOverview | null>(null);

  useEffect(() => {
    if (!existing) return;
    void messagingHasSecret(existing.id)
      .then(setHasSecret)
      .catch(() => setHasSecret(false));
  }, [existing]);

  const set = <K extends keyof typeof spec>(key: K, value: (typeof spec)[K]) => setSpec((current) => ({ ...current, [key]: value }));
  const pickKind = (next: MessagingKind) => {
    setKind(next);
    // A new connection starts where a local broker of that kind listens; an edited one keeps what it had.
    if (!existing) setSpec({ ...blankSpec(next), aiAccess: spec.aiAccess });
    setTried(null);
  };

  const save = async (thenTry: boolean) => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    setTried(null);
    try {
      const saved = await messagingSaveConnection({ id: existing?.id ?? "", workspaceId, name: name.trim(), kind, spec });
      // An empty box on a saved connection means «leave the password as it is».
      if (secret) await messagingSetSecret(saved.id, secret);
      if (thenTry) {
        setTried(await messagingGetOverview(saved.id));
        setHasSecret(hasSecret || secret !== "");
        onSaved(saved);
      } else {
        onSaved(saved);
        onClose();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const kafkaLike = kind === "kafka" || kind === "eventhubs";
  const secretLabel = kind === "eventhubs" ? t("messaging.conn.connectionString") : kind === "nats" && !spec.user ? t("messaging.conn.passwordOrToken") : t("messaging.conn.password");

  return (
    <ApiModal
      icon={RadioTower}
      title={existing ? t("messaging.conn.edit") : t("messaging.conn.new")}
      subtitle={t("messaging.conn.subtitle")}
      width="max-w-xl"
      busy={busy}
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={() => void save(true)} disabled={busy || !name.trim()} className={`mr-auto ${buttonClass({ variant: "ghost", size: "sm" })}`}>
            {busy && <Loader2 size={13} className="animate-spin" />}
            {t("messaging.conn.test")}
          </button>
          <button type="button" onClick={onClose} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("common.cancel")}
          </button>
          <button type="button" onClick={() => void save(false)} disabled={busy || !name.trim()} className={buttonClass({ variant: "primary", size: "sm" })}>
            {t("common.save")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="grid grid-cols-[1fr_180px] gap-3">
          <label className={LABEL}>
            {t("messaging.conn.name")}
            <input className={fieldClass({ className: "w-full" })} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("messaging.conn.namePlaceholder")} autoFocus />
          </label>
          <label className={LABEL}>
            {t("messaging.conn.kind")}
            <Select value={kind} onChange={(value) => pickKind(value as MessagingKind)} options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} ariaLabel={t("messaging.conn.kind")} />
          </label>
        </div>

        {kafkaLike ? (
          <label className={LABEL}>
            {kind === "eventhubs" ? t("messaging.conn.namespace") : t("messaging.conn.brokers")}
            <input
              className={fieldClass({ className: "w-full font-mono" })}
              value={spec.brokers}
              onChange={(e) => set("brokers", e.target.value)}
              placeholder={kind === "eventhubs" ? "name.servicebus.windows.net:9093" : "localhost:9092, broker-2:9092"}
              spellCheck={false}
            />
            {kind === "eventhubs" && <span className="text-[11px] text-[var(--cf-text-faint)]">{t("messaging.conn.namespaceHint")}</span>}
          </label>
        ) : (
          <label className={LABEL}>
            {kind === "rabbitmq" ? t("messaging.conn.managementUrl") : t("messaging.conn.natsUrl")}
            <input className={fieldClass({ className: "w-full font-mono" })} value={spec.url} onChange={(e) => set("url", e.target.value)} placeholder={kind === "rabbitmq" ? "http://localhost:15672" : "nats://localhost:4222"} spellCheck={false} />
            {kind === "rabbitmq" && <span className="text-[11px] text-[var(--cf-text-faint)]">{t("messaging.conn.managementHint")}</span>}
          </label>
        )}

        {kind === "kafka" && (
          <div className="grid grid-cols-[180px_1fr] items-end gap-3">
            <label className={LABEL}>
              {t("messaging.conn.sasl")}
              <Select
                value={spec.sasl}
                onChange={(value) => set("sasl", value)}
                options={[
                  { value: "", label: t("messaging.conn.saslNone") },
                  { value: "plain", label: "PLAIN" },
                  { value: "scramSha256", label: "SCRAM-SHA-256" },
                  { value: "scramSha512", label: "SCRAM-SHA-512" },
                ]}
                ariaLabel={t("messaging.conn.sasl")}
              />
            </label>
            <label className="flex h-[30px] items-center gap-2 text-[12px] text-[var(--cf-text)]">
              <Checkbox checked={spec.tls} onChange={(checked) => set("tls", checked)} />
              TLS
            </label>
          </div>
        )}
        {kind === "nats" && (
          <label className="flex items-center gap-2 text-[12px] text-[var(--cf-text)]">
            <Checkbox checked={spec.tls} onChange={(checked) => set("tls", checked)} />
            TLS
          </label>
        )}

        <div className={`grid gap-3 ${kind === "eventhubs" ? "grid-cols-1" : "grid-cols-2"}`}>
          {kind !== "eventhubs" && (kind !== "kafka" || spec.sasl !== "") && (
            <label className={LABEL}>
              {t("messaging.conn.user")}
              <input className={fieldClass({ className: "w-full" })} value={spec.user} onChange={(e) => set("user", e.target.value)} spellCheck={false} autoComplete="off" />
            </label>
          )}
          {(kind !== "kafka" || spec.sasl !== "") && (
            <label className={LABEL}>
              {secretLabel}
              <input
                type="password"
                className={fieldClass({ className: "w-full" })}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={hasSecret ? t("messaging.conn.secretSaved") : ""}
                autoComplete="new-password"
              />
            </label>
          )}
        </div>
        {kind === "rabbitmq" && (
          <label className={LABEL}>
            {t("messaging.conn.vhost")}
            <input className={fieldClass({ className: "w-[180px] font-mono" })} value={spec.vhost} onChange={(e) => set("vhost", e.target.value)} placeholder="/" spellCheck={false} />
          </label>
        )}

        <label className={LABEL}>
          {t("messaging.conn.ai")}
          <div className="w-[260px]">
            <Select
              value={spec.aiAccess}
              onChange={(value) => set("aiAccess", value as MessagingAiAccess)}
              options={[
                { value: "", label: t("messaging.conn.aiNone") },
                { value: "read", label: t("messaging.conn.aiRead") },
                { value: "write", label: t("messaging.conn.aiWrite") },
              ]}
              ariaLabel={t("messaging.conn.ai")}
            />
          </div>
          <span className="text-[11px] text-[var(--cf-text-faint)]">{t("messaging.conn.aiHint")}</span>
        </label>

        {error && (
          <p role="alert" className="whitespace-pre-wrap rounded-md border border-[color-mix(in_oklab,var(--cf-danger)_40%,transparent)] px-2.5 py-2 text-[12px] text-[var(--cf-danger)]">
            {error}
          </p>
        )}
        {tried && (
          <div className="rounded-md border border-[var(--cf-border)] px-2.5 py-2 text-[12px] text-[var(--cf-text-muted)]" data-testid="messaging-tried">
            <span className={chipClass("ok")}>{t("messaging.conn.works")}</span> <span className="font-medium text-[var(--cf-text)]">{tried.product}</span>
            <span className="ml-2">{tried.facts.filter(([, value]) => value).map(([fact, value]) => `${fact} ${value}`).join(" · ")}</span>
          </div>
        )}
      </div>
    </ApiModal>
  );
}
