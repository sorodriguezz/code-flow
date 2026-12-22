import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type RefObject } from "react";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight, Eye, EyeOff, KeyRound, TriangleAlert, WandSparkles, X } from "lucide-react";
import { agentCliSecretForget, agentCliSecretHold, agentCliSecretNames } from "../../lib/tauri/commands";
import type { AgentCliAsk } from "../../lib/tauri/events";
import { keyvaultGeneratePassword } from "../../lib/tauri/keyvaultCommands";
import { pastedSecrets, withoutSecrets, type PastedSecret } from "../../lib/pastedSecrets";
import { secretDestination, writesFile } from "../../lib/secretCommand";
import { registerSecretBox, useAgentCliStore, type SecretKeep } from "../../state/agentCliStore";
import { useT } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";
import { useVaultStore } from "../../state/vaultStore";
import { DEFAULT_RECIPE } from "../../types/vault";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { Select } from "../common/Select";

const CARD = "cf-fade-in mb-1.5 min-w-0 rounded-xl border border-[color-mix(in_oklab,var(--cf-accent)_45%,var(--cf-border))] bg-[var(--cf-surface-raised)] px-2.5 py-2 text-[12.5px] text-[var(--cf-text)]";

/**
 * The secrets of a chat, over its composer (user, 2026-12-22, «Compacta»): the box where the user
 * types one a command needs, and the names of those the chat holds in memory, each with a way to
 * forget it. The values go to the backend and never to the conversation.
 */
export function SecretBox({ conversationId, boxRef }: { conversationId: string | null; boxRef: RefObject<HTMLTextAreaElement | null> }) {
  const ask = useAgentCliStore((s) => (conversationId ? s.asks.find((one) => one.kind === "secret" && one.chat?.conversationId === conversationId) : undefined));

  // Says this chat can show its own questions, so no notice or dialog repeats them (`agentCliStore`).
  useEffect(() => {
    if (!conversationId) return;
    return registerSecretBox(conversationId, () => (boxRef.current?.offsetParent ?? null) !== null);
  }, [conversationId, boxRef]);

  return (
    <>
      {ask && (
        <div className={CARD}>
          <SecretAskForm key={ask.id} ask={ask} />
        </div>
      )}
      {conversationId && <HeldSecrets conversationId={conversationId} />}
    </>
  );
}

/** The form itself — also what the dialog shows for a question that has no chat on screen. */
export function SecretAskForm({ ask, autoFocus = false }: { ask: AgentCliAsk; autoFocus?: boolean }) {
  const t = useT();
  const answerSecret = useAgentCliStore((s) => s.answerSecret);
  const answerById = useAgentCliStore((s) => s.answerById);
  const vaultOpen = useVaultStore((s) => s.unlocked);
  const fields = ask.fields ?? [];
  const typed = fields.some((field) => field.typed);
  const command = ask.detail ?? "";
  const [values, setValues] = useState<string[]>(() => fields.map(() => ""));
  const [shown, setShown] = useState<Record<number, true>>({});
  const [keep, setKeep] = useState<SecretKeep>("chat");
  // Seen by default when it is the command itself that is being approved.
  const [open, setOpen] = useState(fields.length === 0);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const goes = useMemo(() => secretDestination(command), [command]);
  const ready = values.every((value) => value !== "");

  const set = (index: number, value: string) => setValues((before) => before.map((old, i) => (i === index ? value : old)));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (fields.length === 0) {
      answerById(ask.id, true);
      return;
    }
    const empty = values.findIndex((value) => value === "");
    if (empty >= 0) {
      inputs.current[empty]?.focus();
      return;
    }
    answerSecret(ask.id, values, typed ? "once" : keep);
  };

  /** A private key has line breaks a one-line field would drop: taken whole from the paste. */
  const paste = (index: number, event: ClipboardEvent) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.trim().includes("\n")) return;
    event.preventDefault();
    set(index, `${text.trim()}\n`);
  };

  const generate = (index: number) => {
    keyvaultGeneratePassword(DEFAULT_RECIPE)
      .then((password) => {
        set(index, password);
        // Nobody has seen it: with the Llavero open, that is where it should end up.
        if (vaultOpen) setKeep("vault");
      })
      .catch((error) => pushErrorToast(String(error)));
  };

  const title = typed
    ? t("chat.secret.titleTyped")
    : fields.length === 0
      ? t(ask.fresh ? "chat.secret.titleAgain" : "agentcli.secretTitle")
      : fields.length === 1
        ? fields[0].label
        : t("chat.secret.titleMany", { count: fields.length });

  return (
    <form onSubmit={submit} autoComplete="off" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <KeyRound size={14} className="shrink-0 text-[var(--cf-accent)]" />
        <span className="min-w-0 flex-1 basis-40 font-semibold [overflow-wrap:anywhere]">{title}</span>
        <span className="min-w-0 text-[11.5px] text-[var(--cf-text-muted)] [overflow-wrap:anywhere]">
          {goes.hosts.length === 0
            ? t("chat.secret.goesUnknown")
            : t(goes.sure ? "chat.secret.goes" : "chat.secret.goesMaybe", { hosts: goes.hosts.join(", ") })}
        </span>
      </div>

      {fields.length === 0 && <p className="text-[11.5px] text-[var(--cf-text-muted)]">{ask.question}</p>}

      {fields.map((field, index) => {
        const lines = values[index].includes("\n") ? values[index].trim().split("\n").length : 0;
        const label = fields.length === 1 && !typed ? t("chat.secret.placeholder") : field.label;
        return (
          <div key={field.name} className="flex min-w-0 items-center gap-1.5">
            {lines > 0 ? (
              <span className="flex h-[30px] min-w-0 flex-1 items-center gap-1 rounded-md bg-[var(--cf-hover)] pl-2.5 pr-1 text-[var(--cf-text-muted)]">
                <span className="min-w-0 flex-1 truncate">{t("chat.secret.lines", { count: lines })}</span>
                <button type="button" onClick={() => set(index, "")} aria-label={t("chat.secret.clear")} title={t("chat.secret.clear")} className={iconButtonClass({ size: "xs" })}>
                  <X size={12} />
                </button>
              </span>
            ) : (
              <input
                ref={(element) => {
                  inputs.current[index] = element;
                }}
                autoFocus={autoFocus && index === 0}
                type={shown[index] ? "text" : "password"}
                value={values[index]}
                onChange={(event) => set(index, event.target.value)}
                onPaste={(event) => paste(index, event)}
                placeholder={label}
                aria-label={field.label}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className={fieldClass({ className: "flex-1 font-mono" })}
              />
            )}
            {lines === 0 && (
              <button
                type="button"
                onClick={() => setShown(({ [index]: was, ...rest }) => (was ? rest : { ...rest, [index]: true }))}
                aria-pressed={!!shown[index]}
                aria-label={t(shown[index] ? "chat.secret.hide" : "chat.secret.show")}
                title={t(shown[index] ? "chat.secret.hide" : "chat.secret.show")}
                className={iconButtonClass({ size: "md" })}
              >
                {shown[index] ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            )}
            {field.create && (
              <button type="button" onClick={() => generate(index)} aria-label={t("chat.secret.generate")} title={t("chat.secret.generate")} className={iconButtonClass({ size: "md" })}>
                <WandSparkles size={14} />
              </button>
            )}
            {index === fields.length - 1 && (
              <button type="submit" disabled={!ready} className={buttonClass({ variant: "primary", size: "lg" })}>
                {t("chat.secret.use")}
              </button>
            )}
          </div>
        );
      })}

      {writesFile(command) && (
        <p className="flex items-start gap-1.5 rounded-md bg-[color-mix(in_oklab,var(--cf-warning)_11%,transparent)] px-2 py-1 text-[11.5px] leading-snug">
          <TriangleAlert size={12} className="mt-0.5 shrink-0 text-[var(--cf-warning)]" />
          {t("chat.secret.file")}
        </p>
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex h-6 items-center gap-1 rounded px-1 text-[12px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
        >
          <ChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
          {t("chat.secret.command")}
        </button>
        <span className="flex-1" />
        {typed ? (
          <span className="text-[11.5px] text-[var(--cf-text-muted)]">{t("chat.secret.notKept")}</span>
        ) : (
          fields.length > 0 && (
            <span className="w-[170px] min-w-0">
              <Select
                size="sm"
                value={keep}
                onChange={(value) => setKeep(value as SecretKeep)}
                ariaLabel={t("chat.secret.keep")}
                options={[
                  { value: "chat", label: t("chat.secret.keepChat") },
                  { value: "once", label: t("chat.secret.keepOnce") },
                  { value: "vault", label: t(vaultOpen ? "chat.secret.keepVault" : "chat.secret.keepVaultLocked"), disabled: !vaultOpen },
                ]}
              />
            </span>
          )
        )}
        <button type="button" onClick={() => answerById(ask.id, false)} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t(fields.length === 0 ? "agentcli.deny" : "chat.secret.refuse")}
        </button>
        {fields.length === 0 && (
          <button type="submit" className={buttonClass({ variant: "primary", size: "sm" })}>
            {t("agentcli.allow")}
          </button>
        )}
      </div>

      {open && (
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed select-text [overflow-wrap:anywhere]">
          {command}
        </pre>
      )}
    </form>
  );
}

function HeldSecrets({ conversationId }: { conversationId: string }) {
  const t = useT();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void agentCliSecretNames(conversationId)
        .then((found) => live && setNames(found))
        .catch(() => undefined);
    setNames([]);
    read();
    // Also when one held before the chat had an id: the chat that takes it is told by its own id.
    const stop = listen<string>("agentcli:held", (event) => {
      if (event.payload === conversationId) read();
    });
    return () => {
      live = false;
      void stop.then((off) => off());
    };
  }, [conversationId]);
  if (names.length === 0) return null;
  return (
    <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-1 px-1 text-[11.5px] text-[var(--cf-text-muted)]">
      <KeyRound size={11} className="shrink-0" />
      <span>{t("chat.secret.held")}</span>
      {names.map((name) => (
        <span key={name} className="inline-flex min-w-0 items-center gap-0.5 rounded bg-[var(--cf-hover)] pl-1.5 font-mono text-[11px] text-[var(--cf-text)]">
          <span className="truncate">${name}</span>
          <button
            type="button"
            onClick={() => void agentCliSecretForget(conversationId, name).catch((error) => pushErrorToast(String(error)))}
            aria-label={t("chat.secret.forget", { name })}
            title={t("chat.secret.forget", { name })}
            className="rounded p-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-press)] hover:text-[var(--cf-text)]"
          >
            <X size={11} />
          </button>
        </span>
      ))}
    </div>
  );
}

/**
 * Stops a message that carries a token before it goes out. `check` is what a composer asks on send:
 * `true` when the message has to wait for the person; the card it then draws sends it either way.
 */
export function usePastedSecrets({ conversationId, text, setText, send }: { conversationId: string | null; text: string; setText: (text: string) => void; send: () => void }) {
  const [found, setFound] = useState<PastedSecret[]>([]);
  /** The message without its tokens, on its way out: sent once the composer holds exactly this. */
  const [covered, setCovered] = useState<string | null>(null);
  const allowed = useRef(false);
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    // The text changed, so the question is about something that may not be there any more.
    setFound((before) => (before.length > 0 && !before.every((one) => text.includes(one.value)) ? [] : before));
    if (covered === null) return;
    // Never before the draft really changed: `send` reads it, and an early one would carry the token.
    if (text === covered) {
      setCovered(null);
      sendRef.current();
    } else if (pastedSecrets(text).length === 0) setCovered(null);
  }, [text, covered]);

  const check = (message: string): boolean => {
    if (allowed.current) return false;
    const secrets = pastedSecrets(message);
    setFound(secrets);
    return secrets.length > 0;
  };
  const go = () => {
    setFound([]);
    allowed.current = true;
    try {
      sendRef.current();
    } finally {
      allowed.current = false;
    }
  };
  const cover = async () => {
    try {
      for (const secret of found) await agentCliSecretHold(conversationId ?? "", secret.name, secret.value);
    } catch (error) {
      pushErrorToast(String(error));
      return;
    }
    const next = withoutSecrets(text, found);
    setFound([]);
    setCovered(next);
    setText(next);
  };
  return { check, card: found.length > 0 ? <PastedSecretCard found={found} onSend={go} onCover={() => void cover()} onClose={() => setFound([])} /> : null };
}

function PastedSecretCard({ found, onSend, onCover, onClose }: { found: PastedSecret[]; onSend: () => void; onCover: () => void; onClose: () => void }) {
  const t = useT();
  const cover = useRef<HTMLButtonElement>(null);
  useEffect(() => cover.current?.focus(), []);
  return (
    <div
      role="alertdialog"
      aria-label={t("chat.secret.pasted")}
      className={CARD}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex items-center gap-2">
        <KeyRound size={14} className="shrink-0 text-[var(--cf-accent)]" />
        <span className="min-w-0 flex-1 font-semibold">{t("chat.secret.pasted")}</span>
        <button type="button" onClick={onClose} aria-label={t("common.close")} title={t("common.close")} className={iconButtonClass({ size: "xs" })}>
          <X size={12} />
        </button>
      </div>
      <p className="mt-0.5 pl-[22px] text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
        {t("chat.secret.pastedHint", { what: [...new Set(found.map((one) => one.what))].join(", ") })}
      </p>
      <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
        <button type="button" onClick={onSend} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t("chat.secret.sendAnyway")}
        </button>
        <button ref={cover} type="button" onClick={onCover} className={buttonClass({ variant: "primary", size: "sm" })}>
          {t("chat.secret.cover")}
        </button>
      </div>
    </div>
  );
}
