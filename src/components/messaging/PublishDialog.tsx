/**
 * Publishing one message — a new one, or a copy of one that is on screen («Reenviar»). A resend
 * leaves the original where it was: taking it out of a queue is «Vaciar», a different decision.
 */
import { useState } from "react";
import { Loader2, Plus, Send, X } from "lucide-react";
import { ApiModal } from "../api/ApiModal";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { CAPABILITIES } from "../../lib/messaging/model";
import { messagingPublish, type MessagingConnection, type MessagingOutgoing, type MessagingPublished } from "../../lib/tauri/messagingCommands";

const LABEL = "flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]";

export function PublishDialog({ connection, initial, resend, onClose, onDone }: { connection: MessagingConnection; initial: MessagingOutgoing; resend: boolean; onClose: () => void; onDone: (done: MessagingPublished) => void }) {
  const t = useT();
  const can = CAPABILITIES[connection.kind];
  const [message, setMessage] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof MessagingOutgoing>(key: K, value: MessagingOutgoing[K]) => setMessage((current) => ({ ...current, [key]: value }));
  const setHeader = (index: number, part: 0 | 1, value: string) =>
    set(
      "headers",
      message.headers.map((header, at) => (at === index ? ((part === 0 ? [value, header[1]] : [header[0], value]) as [string, string]) : header)),
    );

  const publish = async () => {
    if (busy || (!message.channel.trim() && !message.exchange.trim())) return;
    setBusy(true);
    setError("");
    try {
      onDone(await messagingPublish(connection.id, message));
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const target = connection.kind === "rabbitmq" ? (message.exchange.trim() ? t("messaging.publish.routingKey") : t("messaging.publish.queue")) : connection.kind === "nats" ? t("messaging.publish.subject") : t("messaging.publish.topic");

  return (
    <ApiModal
      icon={Send}
      title={resend ? t("messaging.publish.resendTitle") : t("messaging.publish.title")}
      subtitle={resend ? t("messaging.publish.resendSubtitle") : connection.name}
      width="max-w-2xl"
      busy={busy}
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("common.cancel")}
          </button>
          <button type="button" onClick={() => void publish()} disabled={busy || (!message.channel.trim() && !message.exchange.trim())} className={buttonClass({ variant: "primary", size: "sm" })}>
            {busy && <Loader2 size={13} className="animate-spin" />}
            {resend ? t("messaging.publish.resend") : t("messaging.publish.send")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <div className={`grid gap-3 ${can.exchange || can.partitions ? "grid-cols-[1fr_200px]" : "grid-cols-1"}`}>
          <label className={LABEL}>
            {target}
            <input className={fieldClass({ className: "w-full font-mono" })} value={message.channel} onChange={(e) => set("channel", e.target.value)} spellCheck={false} autoFocus={!resend} />
          </label>
          {can.exchange && (
            <label className={LABEL}>
              {t("messaging.publish.exchange")}
              <input className={fieldClass({ className: "w-full font-mono" })} value={message.exchange} onChange={(e) => set("exchange", e.target.value)} placeholder={t("messaging.publish.exchangeDefault")} spellCheck={false} />
            </label>
          )}
          {can.partitions && (
            <label className={LABEL}>
              {t("messaging.publish.partition")}
              <input
                type="number"
                min={0}
                className={fieldClass({ className: "w-full font-mono" })}
                value={message.partition ?? 0}
                onChange={(e) => set("partition", Number.isFinite(e.target.valueAsNumber) ? Math.max(0, Math.trunc(e.target.valueAsNumber)) : 0)}
              />
            </label>
          )}
        </div>
        {can.key && (
          <label className={LABEL}>
            {t("messaging.publish.key")}
            <input className={fieldClass({ className: "w-full font-mono" })} value={message.key} onChange={(e) => set("key", e.target.value)} spellCheck={false} />
          </label>
        )}
        <label className={LABEL}>
          {t("messaging.publish.body")}
          <textarea
            className="h-48 resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-2 font-mono text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
            value={message.body}
            onChange={(e) => set("body", e.target.value)}
            spellCheck={false}
          />
        </label>
        <div className={LABEL}>
          <span className="flex items-center gap-2">
            {t("messaging.headers")}
            <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("messaging.publish.addHeader")} onClick={() => set("headers", [...message.headers, ["", ""]])}>
              <Plus size={12} />
            </button>
          </span>
          {message.headers.map(([name, value], index) => (
            <div key={index} className="flex items-center gap-2">
              <input className={fieldClass({ size: "sm", className: "w-[200px] font-mono" })} value={name} onChange={(e) => setHeader(index, 0, e.target.value)} placeholder={t("messaging.publish.headerName")} spellCheck={false} />
              <input className={fieldClass({ size: "sm", className: "flex-1 font-mono" })} value={value} onChange={(e) => setHeader(index, 1, e.target.value)} placeholder={t("messaging.publish.headerValue")} spellCheck={false} />
              <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("messaging.publish.removeHeader")} onClick={() => set("headers", message.headers.filter((_, at) => at !== index))}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        {error && (
          <p role="alert" className="whitespace-pre-wrap rounded-md border border-[color-mix(in_oklab,var(--cf-danger)_40%,transparent)] px-2.5 py-2 text-[12px] text-[var(--cf-danger)]">
            {error}
          </p>
        )}
      </div>
    </ApiModal>
  );
}
