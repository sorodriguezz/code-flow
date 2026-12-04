import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ShieldAlert, X } from "lucide-react";
import { hdpDismissTurnCheck, hdpTurnCheck, type HdpTurnCheck } from "../../lib/tauri/harnessCommands";
import { useT } from "../../state/languageStore";

/**
 * Above a chat's composer, only where HDP is on: what CodeFlow found after the last turn that
 * changed files — new files out of the repository's layout, or approved checks that failed. The
 * next turn is told the same once (`harness::evidence::turn_note`); this is the person's view of
 * it. Asked again after every turn (`sending` goes false) and whenever HDP's state changes.
 */
export function HdpTurnBanner({ conversationId, sending }: { conversationId: string; sending: boolean }) {
  const t = useT();
  const [check, setCheck] = useState<HdpTurnCheck | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (sending) return;
    let live = true;
    const ask = () => {
      void hdpTurnCheck(conversationId)
        .then((found) => live && setCheck(found))
        .catch(() => live && setCheck(null));
    };
    ask();
    const off = listen<{ conversationId?: string }>("harness:changed", (event) => {
      if (!event.payload.conversationId || event.payload.conversationId === conversationId) ask();
    });
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [conversationId, sending]);

  if (sending || !check) return null;
  const failed = check.checks === "failed" || check.checks === "error";
  const summary = [
    check.layout.length > 0 ? t("hdp.turnLayout", { n: check.layout.length }) : null,
    failed ? t("hdp.turnChecks", { status: check.checks.toUpperCase() }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="mb-1.5 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
      <div className="flex items-center gap-2">
        <ShieldAlert size={13} className="shrink-0 text-[var(--cf-warning,#b45309)]" />
        <button className="min-w-0 flex-1 truncate text-left" onClick={() => setOpen(!open)} title={t("hdp.turnDetails")}>
          {t("hdp.turnFound", { repo: check.repository })} {summary}
        </button>
        <button
          className="shrink-0 rounded p-0.5 hover:bg-[var(--cf-hover)]"
          aria-label={t("hdp.turnDismiss")}
          title={t("hdp.turnDismiss")}
          onClick={() => {
            setCheck(null);
            void hdpDismissTurnCheck(conversationId);
          }}
        >
          <X size={12} />
        </button>
      </div>
      {open && (
        <div className="mt-1.5 space-y-1 pl-5 text-[11.5px]">
          {check.layout.map((f) => (
            <p key={f.file}>
              <span className="font-mono text-[var(--cf-text)]">{f.file}</span> {f.message}
            </p>
          ))}
          {failed && <pre className="whitespace-pre-wrap font-mono text-[11px]">{check.failures}</pre>}
          <p>{t("hdp.turnNext")}</p>
        </div>
      )}
    </div>
  );
}
