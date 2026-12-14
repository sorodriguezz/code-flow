import { useEffect, useMemo, useRef, useState } from "react";
import { Check, CircleHelp, Minus, X } from "lucide-react";
import { providerDisplayLabel } from "../../lib/aiProviders";
import { useEnforcesReadOnly } from "../../lib/readOnlyEngines";
import { agentTransportKey, getSetting } from "../../lib/tauri/commands";
import { turnAbilities, type TurnAbilityState } from "../../lib/turnAbilities";
import type { ChatPermissions } from "../../lib/chatPermissions";
import { useT } from "../../state/languageStore";
import { COMPOSER_ICON } from "../chat/composerChip";

const STATE_LABEL = { yes: "turnCan.state.yes", limited: "turnCan.state.limited", no: "turnCan.state.no" } as const;

const MARK: Record<TurnAbilityState, string> = {
  yes: "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]",
  limited: "bg-[color-mix(in_oklab,var(--cf-warning)_16%,transparent)] text-[var(--cf-warning)]",
  no: "bg-[var(--cf-press)] text-[var(--cf-text-muted)]",
};

/**
 * «Qué puede hacer este turno», beside the model: read the code, edit files, run commands, use the
 * app's tools, browse — each a yes, an «en parte» or a no for the engine, plan mode and permissions
 * the row already shows, with the reason in a sentence. The table is `lib/turnAbilities`; this only
 * draws it. Nothing here is sent to a model: it is the composer explaining itself.
 */
export function TurnAbilities({
  chat,
  provider,
  planMode,
  permissions,
}: {
  chat: "repo" | "workspace";
  provider: string;
  planMode: boolean;
  permissions: ChatPermissions;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // Unknown reads as enforced for the instant before the backend answers, as the Chat app's panel
  // does, so a row does not flicker between two sentences.
  const enforcesReadOnly = useEnforcesReadOnly(provider) ?? true;
  // The engine's transport is a setting; read when the panel opens, since it can change in Ajustes.
  const [transportCli, setTransportCli] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void getSetting(agentTransportKey(provider))
      .then((value) => live && setTransportCli(value === "cli"))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, provider]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const rows = useMemo(
    () => turnAbilities({ chat, provider, plan: planMode, permissions, enforcesReadOnly, transportCli }),
    [chat, provider, planMode, permissions, enforcesReadOnly, transportCli],
  );
  const name = providerDisplayLabel(provider, t);
  const params = { provider: name, full: t("assistant.permissions.full") };

  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((was) => !was)}
        title={t("turnCan.title")}
        aria-label={t("turnCan.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--cf-hover)] ${
          open ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
        }`}
      >
        <CircleHelp {...COMPOSER_ICON} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t("turnCan.title")}
          className="absolute bottom-[calc(100%+6px)] left-0 z-30 w-[320px] max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-3 text-[12px] shadow-[var(--cf-shadow)]"
        >
          <p className="text-[11.5px] font-semibold text-[var(--cf-text)]">{t("turnCan.title")}</p>
          <p className="mb-2 text-[10.5px] text-[var(--cf-text-muted)]">{t("turnCan.heading", params)}</p>
          <ul className="space-y-1.5">
            {rows.map((row) => {
              const Icon = row.state === "yes" ? Check : row.state === "limited" ? Minus : X;
              return (
                <li key={row.id} className="flex items-start gap-2">
                  <span className={`mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full ${MARK[row.state]}`} aria-hidden>
                    <Icon size={9} strokeWidth={3} />
                  </span>
                  <span className="min-w-0">
                    <span className={row.state === "no" ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}>
                      {t(row.label)}
                      {/* The mark is colour and shape; the word is what a screen reader gets. */}
                      <span className="sr-only"> — {t(STATE_LABEL[row.state])}</span>
                      {row.state === "limited" && (
                        <span className="ml-1.5 text-[10.5px] text-[var(--cf-warning)]" aria-hidden>
                          {t("turnCan.state.limited")}
                        </span>
                      )}
                    </span>
                    <span className="block text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">{t(row.detail, params)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 border-t border-[var(--cf-border)] pt-2 text-[10.5px] text-[var(--cf-text-muted)]">{t("turnCan.footer")}</p>
        </div>
      )}
    </div>
  );
}
